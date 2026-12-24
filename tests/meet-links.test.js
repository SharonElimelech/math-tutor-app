import assert from "node:assert/strict";
import test from "node:test";

import { linkNewStudents } from "../push-server/meet.js";
import worker, { kvStore } from "../push-server/worker.js";
import { createSnapshot } from "../src/data.js";
import { mergeSnapshots } from "../src/sync.js";
import { open, phone } from "./phone.js";
import { calendar, fresh, inMinutes, machine, signedIn } from "./signed-in.js";

const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const VAPID = { VAPID_PRIVATE_JWK: JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey)), VAPID_PUBLIC_KEY: "k" };

// מה שהטלפון של בעל החשבון שמע, ומה שירות ההתראות עונה
let heard = [], answer = 201;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://push.test/")) return realFetch(url, init);
  if (answer < 300) heard.push(JSON.parse(open(init.body)));
  return new Response(null, { status: answer });
};

const DAY = 24 * 3600e3, HERS = "https://meet.google.com/abc-defg-hij";
const READY = ["aaa-aaaa-aaa", "bbb-bbbb-bbb", "ccc-cccc-ccc", "ddd-dddd-ddd", "eee-eeee-eee"].map(room => `https://meet.google.com/${room}`);
const student = (id, name, more) => ({ id, name, ...more });
const dan = student("s2", "דן לוי", { studentPhone: "0522222222" }), gil = student("s3", "גיל", { studentPhone: "0523333333" });

// החשבון של המורה, עם דנה שיש לה קישור משלה. minute = השעון של השרת, ו-add ו-edit = שמירה מהאפליקציה
async function tutor({ data = calendar(60), ready = READY } = {}) {
  heard = []; answer = 201;
  const env = fresh(VAPID), kv = kvStore(env), pc = machine(env), call = await signedIn(env, "owner", data);
  await call("owner", "PUT", "/me/meet/device", { id: "device-phone", sub: { endpoint: "https://push.test/phone", keys: phone } });
  const upload = links => pc("POST", "/meet/ready", { links });
  await upload(ready);
  const minute = (now, store = kv) => linkNewStudents(env, store, now);
  await minute();
  const account = async () => (await call("owner", "GET", "/me/data")).json;
  const save = async change => {
    const { data, version } = await account();
    return call("owner", "PUT", "/me/data", { baseVersion: version, data: change(data), meet: true });
  };
  return {
    env, kv, pc, call, upload, minute, account, save,
    add: (...more) => save(d => ({ ...d, students: [...d.students, ...more] })),
    edit: (id, fields) => save(d => ({ ...d, students: d.students.map(s => s.id === id ? { ...s, ...fields } : s) })),
    links: async () => Object.fromEntries((await account()).data.students.map(s => [s.name, s.meetLink]))
  };
}

test("a new student with a phone gets a ready link within a minute, and the PC gets the lesson", async () => {
  const { add, save, minute, account, pc } = await tutor();
  await add(dan); await save(d => ({ ...d, lessons: [...d.lessons, { id: "l2", studentId: "s2", ...inMinutes(90) }] }));
  const before = await account();
  await minute();
  const after = await account(), [dana, his] = before.data.students;
  assert.deepEqual(after.data, { ...before.data, students: [dana, { ...his, meetLink: READY[0] }] }, "nothing else changed");
  assert.equal(after.version, before.version + 1, "the devices hear of it like of a change from another device");
  assert.deepEqual((await pc("GET", "/meet/feed")).json.messages.map(m => m.text).at(-1), `היי דן, אפשר להיכנס לשיעור: ${READY[0]}`);
  await minute();
  assert.equal((await account()).version, after.version, "once");
});

test("the tutor hears which student got a link, and when only a few are left", async () => {
  const { add, minute } = await tutor();
  await add(dan); await minute();
  assert.deepEqual(heard.map(({ title, body, url }) => [title, body, url]), [["לדן לוי יש עכשיו קישור Meet", "הוא יישלח בוואטסאפ בשעת כל שיעור. למי שלא לומד אונליין מוחקים את הקישור בכרטיס.", "./?view=students"]]);
  await add(gil); await minute();
  assert.match(heard[1].body, / קישורים מוכנים שנשארו לתלמידים חדשים: 3\.$/);
  await add(student("s4", "נועה", { phone: "0524444444" }), student("s5", "עמית", { phone: "0525555555" })); await minute();
  assert.match(heard[3].body, /: 1\.$/);
  assert.equal(new Set(heard.map(h => h.tag)).size, 4, "one alert does not replace another");
});

test("whoever was already in the app without a link stays without one", async () => {
  const data = calendar(60); data.students.push(student("s8", "הדר", { studentPhone: "0528888888" }), student("s9", "רואה חשבון"));
  const { edit, minute, links } = await tutor({ data });
  await edit("s9", { phone: "0529999999" }); await minute();
  assert.deepEqual([await links(), heard], [{ דנה: HERS, הדר: undefined, "רואה חשבון": undefined }, []]);
});

test("a student who was added by name only gets a link when a phone is written", async () => {
  const { add, edit, minute, links } = await tutor();
  await add(student("s2", "דן")); await minute();
  assert.equal((await links()).דן, undefined);
  await edit("s2", { phone: "0522222222" }); await minute();
  assert.equal((await links()).דן, READY[0], "a parent's phone will do");
});

test("a student gets a link once, and a link goes to one student", async () => {
  const { add, edit, save, minute, links } = await tutor();
  await add(dan); await minute();
  await edit("s2", { meetLink: "" }); await minute();
  assert.equal((await links())["דן לוי"], undefined, "a link that was deleted in the card stays deleted");
  await add(gil); await minute();
  assert.equal((await links()).גיל, READY[1], "דן knows the first one");
  await save(d => ({ ...d, students: d.students.filter(s => s.id !== "s3") }));
  await add(student("s4", "נועה", { phone: "0524444444", meetLink: READY[2] }), student("s5", "עמית", { phone: "0525555555" })); await minute();
  assert.deepEqual(await links(), { דנה: HERS, "דן לוי": undefined, נועה: READY[2], עמית: READY[3] }, "nor one that a student who left knows, nor one that was pasted by hand");
});

test("with the switch off nobody gets a link, and another tutor's students never do", async () => {
  const off = calendar(60); off.settings.meetAuto = false;
  const { env, add, save, minute, links } = await tutor({ data: off });
  await add(dan); await minute();
  assert.equal((await links())["דן לוי"], undefined);
  const other = calendar(60); other.students.push(dan);
  const call = await signedIn(env, "someone", other);
  await save(d => ({ ...d, settings: { ...d.settings, meetAuto: true } })); await minute(); await add(gil); await minute();
  assert.equal((await links()).גיל, READY[0]);
  const { json } = await call("someone", "GET", "/me/data");
  assert.deepEqual([json.version, json.data.students[1].meetLink], [1, undefined]);
});

test("a change that is saved at the same moment is not lost, and the link comes a minute later", async () => {
  const { kv, add, edit, minute, account } = await tutor(); await add(dan);
  let saved = false;
  await minute(undefined, { ...kv, get: async (...args) => { if (!saved) { saved = true; await edit("s2", { price: 150 }); } return kv.get(...args); } });
  const his = async () => { const { price, meetLink } = (await account()).data.students[1]; return [price, meetLink]; };
  assert.deepEqual([await his(), heard], [[150, undefined], []]);
  await minute();
  assert.deepEqual([await his(), heard.length], [[150, READY[0]], 1]);
});

test("when no link is left the tutor hears it once for each student, and gets one as soon as there are new links", async () => {
  const { add, minute, links, upload } = await tutor({ ready: [READY[0]] });
  await add(dan, gil);
  answer = 503; await minute(); assert.equal(heard.length, 0);
  answer = 201; await minute(); await minute();
  assert.deepEqual(heard.map(({ title, body }) => [title, body]), [["אין קישור Meet לגיל", "הקישורים המוכנים לתלמידים חדשים נגמרו. אפשר להדביק קישור בכרטיס התלמיד."]]);
  await upload([READY[1]]); await minute();
  assert.deepEqual([await links(), heard.length], [{ דנה: HERS, "דן לוי": READY[0], גיל: READY[1] }, 2]);
});

test("a link that nobody used for almost a year is not given: Google drops it", async () => {
  const { add, minute, links } = await tutor(); await add(dan);
  await minute(Date.now() + 351 * DAY);
  assert.equal((await links())["דן לוי"], undefined);
  await minute(Date.now() + 349 * DAY);
  assert.equal((await links())["דן לוי"], READY[0]);
});

test("only the PC adds ready links, only Meet rooms are taken, and it hears how many are left", async () => {
  const { env, add, minute, upload } = await tutor({ ready: [] });
  for (const key of [null, "wrong"]) assert.equal((await machine(env, key)("POST", "/meet/ready", { links: READY })).status, 401);
  assert.deepEqual((await upload([READY[0], "meet.google.com/AAA-aaaa-aaa", "https://zoom.us/j/1", "", null, 5, READY[1]])).json, { ready: 2 });
  for (const bad of [undefined, "x", {}]) assert.deepEqual((await upload(bad)).json, { ready: 2 }, "a bad list changes nothing");
  await add(dan); await minute();
  assert.deepEqual((await upload([READY[0], READY[2]])).json, { ready: 2 }, "a link that was given is not ready again");
  const codes = []; for (let i = 0; i < 31; i++) codes.push((await machine(env, "wrong")("POST", "/meet/ready", {})).status);
  assert.equal(codes.at(-1), 429, "guessing is slow");
});

test("the server's clock does it every minute, also when a lesson's alert fails", async () => {
  const { env, add, links, kv } = await tutor(); await add(dan);
  await kv.put("meet:results", "not json");
  const jobs = [];
  await worker.scheduled({ cron: "* * * * *" }, env, { waitUntil: job => jobs.push(job) }); await Promise.allSettled(jobs);
  assert.equal((await links())["דן לוי"], READY[0]);
});

test("a card that was open while the link came, and was saved without it, does not delete it", async () => {
  const { add, minute, account } = await tutor(); await add(dan);
  const { data: base } = await account();
  await minute();
  const { data: remote } = await account();
  const local = createSnapshot(base.students.map(s => s.id === "s2" ? { ...s, price: 150, meetLink: "" } : s), base.lessons, base.settings);
  const { price, meetLink } = mergeSnapshots(base, local, remote).students[1];
  assert.deepEqual([price, meetLink], [150, READY[0]]);
});
