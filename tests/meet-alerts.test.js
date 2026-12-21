import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { watchLessons } from "../push-server/meet.js";
import worker, { kvStore } from "../push-server/worker.js";
import { open, phone } from "./phone.js";
import { calendar, fresh, machine, signedIn } from "./signed-in.js";

const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const VAPID = { VAPID_PRIVATE_JWK: "\uFEFF" + JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey)), VAPID_PUBLIC_KEY: "k" };

// שירות ההתראות של הטלפון: מה הגיע לכל כתובת, ומה הוא עונה
let pushes = [], answers = {};
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://push.test/")) return realFetch(url, init);
  const name = String(url).slice(18);
  if (answers[name] === "no network") throw new TypeError("fetch failed");
  pushes.push({ to: name, ...(init.body ? JSON.parse(open(init.body)) : { title: "empty" }), headers: init.headers });
  return new Response(null, { status: answers[name] ?? 201 });
};

// שיעור בעוד שעה. watch(n) = הבדיקה של השרת n דקות אחרי תחילת השיעור, מחזיר את הכותרות שנשלחו בה
const HOUR = 60 * 60e3;
async function lesson(data = calendar(60), devices = ["phone"]) {
  pushes = []; answers = {};
  const env = fresh(VAPID), call = await signedIn(env, "owner", data), kv = kvStore(env), pc = machine(env);
  for (const name of devices) await call("owner", "PUT", "/me/meet/device", { id: `device-${name}`, sub: { endpoint: `https://push.test/${name}`, keys: phone } });
  const { date, time } = data.lessons[0], key = `l1:${date}:${time}`;
  const start = Math.floor((Date.now() + HOUR) / 60e3) * 60e3;
  return { env, call, kv, key, start,
    report: code => pc("POST", "/meet/report", { results: [{ key, name: "דנה", code }] }),
    watch: async minutes => { const had = pushes.length; await watchLessons(env, kv, start + minutes * 60e3); return pushes.slice(had).map(p => p.title); } };
}
const MAYBE = ["הקישור אולי לא יישלח לדנה"], NOT = ["הקישור לא נשלח לדנה"], UNSURE = ["לא בטוח שהקישור נשלח לדנה"];

test("the PC said nothing: a warning one minute before the lesson, and again when the link did not go out", async () => {
  const { watch, key } = await lesson();
  assert.deepEqual([await watch(-3), await watch(-2), await watch(-1), await watch(0), await watch(2)], [[], [], MAYBE, [], []]);
  assert.deepEqual([await watch(3), await watch(4), await watch(29), await watch(60)], [UNSURE, [], [], []], "without a report it may have gone out");
  const [first] = pushes;
  assert.deepEqual([first.body, first.tag, first.url], [`המחשב לא מוכן. אולי הוא כבוי, בלי אינטרנט, או שכרום סגור. השיעור ב-${key.slice(-5)}.`, `meet-${key}`, `./?view=home&meet=${encodeURIComponent(key)}`]);
  assert.deepEqual([first.headers["Content-Encoding"], first.headers.Urgency], ["aes128gcm", "high"]);
});

test("all is well: not one alert", async () => {
  const { watch, report } = await lesson();
  await report("ready");
  assert.deepEqual([await watch(-3), await watch(-1), await watch(0)], [[], [], []]);
  await report("sent");
  assert.deepEqual([await watch(1), await watch(3), await watch(10)], [[], [], []]);
});

test("a problem found before the lesson is said at once, and again only if the link did not go out", async () => {
  const fixed = await lesson();
  await fixed.report("signed_out");
  assert.deepEqual([await fixed.watch(-3), await fixed.watch(-1)], [MAYBE, []]);
  await fixed.report("sent");
  assert.deepEqual(await fixed.watch(3), []);
  assert.match(pushes[0].body, /^וואטסאפ ווב לא מחובר במחשב\. השיעור ב-\d\d:\d\d\.$/);

  const still = await lesson();
  await still.report("signed_out"); await still.watch(-3);
  assert.deepEqual([await still.watch(3), await still.watch(4)], [NOT, []]);
});

test("a try that failed after the start waits for the next tries; one that may have gone out is said at once", async () => {
  const { watch, report } = await lesson();
  await report("ready"); await report("send_failed");
  assert.deepEqual([await watch(1), await watch(2), await watch(3)], [[], [], NOT]);
  const other = await lesson();
  await other.report("unclear");
  assert.deepEqual([await other.watch(1), await other.watch(3)], [UNSURE, []]);
  assert.equal(pushes[0].body, "כדאי להסתכל בצ'אט לפני ששולחים שוב.");
});

test("every reason has its own words", async () => {
  const words = {};
  for (const code of ["no_phone", "no_whatsapp", "signed_out", "send_failed", "daily_cap"]) {
    const { report, watch } = await lesson();
    await report(code); assert.deepEqual(await watch(3), NOT, code);
    words[code] = pushes[0].body;
  }
  assert.deepEqual(words, {
    no_phone: "אין מספר טלפון בכרטיס התלמיד. אפשר לשלוח ידנית.",
    no_whatsapp: "המספר לא נמצא בוואטסאפ. אפשר לשלוח ידנית.",
    signed_out: "וואטסאפ ווב לא מחובר במחשב. אפשר לשלוח ידנית.",
    send_failed: "השליחה מהמחשב נכשלה. אפשר לשלוח ידנית.",
    daily_cap: "המחשב עצר אחרי 40 הודעות היום. אפשר לשלוח ידנית."
  });
});

test("a lesson that was cancelled, or with the switch off, or added a moment ago gets no early warning", async () => {
  const off = calendar(60); off.settings.meetAuto = false;
  const quiet = await lesson(off);
  assert.deepEqual([await quiet.watch(-1), await quiet.watch(3)], [[], []]);
  const gone = await lesson(); await gone.call("owner", "PUT", "/me/data", { baseVersion: 1, data: calendar() });
  assert.deepEqual([await gone.watch(-1), await gone.watch(3)], [[], []]);

  const soon = await lesson(calendar(1));
  await watchLessons(soon.env, soon.kv); assert.equal(pushes.length, 0, "the PC could not have looked yet");
  await soon.report("signed_out"); await watchLessons(soon.env, soon.kv); assert.equal(pushes.length, 1, "it did look");
});

test("every phone hears it, a phone that is gone is dropped, and a busy push service is tried again", async () => {
  const { watch, call, kv } = await lesson(calendar(60), ["phone", "gone"]);
  answers = { gone: 410 };
  await watch(-1);
  assert.deepEqual([pushes.map(p => p.to).sort(), (await call("owner", "GET", "/me/meet")).json.phones], [["gone", "phone"], 1]);
  answers = { phone: 503 };
  assert.deepEqual([await watch(3), await watch(4)], [UNSURE, UNSURE]);
  answers = {};
  assert.deepEqual([await watch(5), await watch(6)], [UNSURE, []]);
  assert.equal((await kv.get("meet:alerted", "json"))[Object.keys(await kv.get("meet:alerted", "json"))[0]], "last");

  const two = await lesson(calendar(60), ["a", "b"]);
  answers = { a: "no network" };
  assert.deepEqual([await two.watch(-1), pushes.map(p => p.to)], [MAYBE, ["b"]], "one bad address does not stop the others");

  const none = await lesson(calendar(60), []);
  assert.deepEqual([await none.watch(-1), await none.kv.get("meet:alerted")], [[], null]);
});

test("the server's clock runs both jobs, each at its own pace", async () => {
  const { env, kv, report } = await lesson(calendar(2));
  await report("signed_out");
  await kv.put("sub:device-123", JSON.stringify({ sub: { endpoint: "https://push.test/reminder" }, items: [{ t: Date.now() - 1000, title: "x", body: "x" }] }));
  const crons = JSON.parse(readFileSync(new URL("../push-server/wrangler.toml", import.meta.url), "utf8").match(/^crons = (\[.*\])$/m)[1]), sent = {};
  for (const cron of crons) {
    pushes = []; const jobs = [];
    await worker.scheduled({ cron }, env, { waitUntil: job => jobs.push(job) }); await Promise.all(jobs);
    sent[cron] = pushes.map(p => p.to);
  }
  assert.deepEqual(sent, { "*/5 * * * *": ["reminder"], "* * * * *": ["phone"] });
});
