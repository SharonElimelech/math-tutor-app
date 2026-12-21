import assert from "node:assert/strict";
import test from "node:test";

import worker, { kvStore } from "../push-server/worker.js";
import { calendar, fresh, machine, signedIn } from "./signed-in.js";

const EMPTY = { meetings: [], messages: [] };

test("only the PC's key opens the list, and a missing secret opens nothing", async () => {
  const env = fresh(); await signedIn(env);
  const { json } = await machine(env)("GET", "/meet/feed");
  assert.deepEqual(json.meetings.map(m => [m.name, m.link]), [["דנה", "https://meet.google.com/abc-defg-hij"]]);
  assert.deepEqual(json.messages.map(m => [m.name, m.phone, m.text]), [["דנה", "972521111111", "היי דנה, אפשר להיכנס לשיעור: https://meet.google.com/abc-defg-hij"]]);
  for (const secret of ["pc-key", "", undefined]) for (const key of [null, "", "undefined", "wrong"]) {
    const call = machine(fresh({ MEET_PC_TOKEN: secret }), key);
    assert.deepEqual([(await call("GET", "/meet/feed")).status, (await call("POST", "/meet/report", { results: [] })).status], [401, 401]);
  }
  const codes = []; for (let i = 0; i < 30; i++) codes.push((await machine(env)("GET", "/meet/feed")).status);
  assert.deepEqual([codes[0], codes.at(-1)], [200, 429], "guessing is slow");
});

test("the list is the owner's signed-in calendar, not another tutor's and not the shortcut's", async () => {
  const env = fresh(), pc = machine(env), list = async () => (await pc("GET", "/meet/feed")).json;
  await signedIn(env, "someone");
  const wa = { key: "shortcut-key-0000000000", items: [{ id: "x", after: 0, until: Date.now() + 1e6, phone: "+972500000000", text: "x" }] };
  await worker.fetch(new Request("https://w.test/sync", { method: "POST", body: JSON.stringify({ id: "device-123", items: [], wa }) }), env);
  assert.deepEqual(await list(), EMPTY);
  const call = await signedIn(env);
  assert.equal((await list()).messages.length, 1);

  await call("owner", "PUT", "/me/data", { baseVersion: 1, data: calendar(-20, 3 * 24 * 60, 15 * 24 * 60) });
  const later = await list();
  assert.deepEqual([later.meetings.length, later.messages.map(m => m.key.split(":")[0])], [2, ["l1"]], "two weeks of meetings, two days of messages, and a lesson that has just started");
  assert.deepEqual((await machine(fresh({ MEET_OWNER_UID: undefined }))("GET", "/meet/feed")).json, EMPTY);
});

test("what the PC reports reaches the owner and nobody else", async () => {
  const env = fresh(), call = await signedIn(env), pc = machine(env);
  const mine = async () => (await call("owner", "GET", "/me/meet")).json;
  const report = (code, key = "l1:x") => pc("POST", "/meet/report", { results: [{ key, name: "דנה", code }] });
  assert.deepEqual(await mine(), { seen: null, last: null, failed: null, phones: 0 });
  await pc("GET", "/meet/feed");
  assert.ok(Math.abs(Date.now() - (await mine()).seen) < 5000);

  await kvStore(env).put("meet:results", JSON.stringify({ old: { name: "דן", code: "unclear", at: Date.now() - 49 * 3600e3 } }));
  await report("made-up"); assert.equal((await mine()).failed, null, "an unknown word is ignored, and two days later a failure is forgotten");
  await report("signed_out"); assert.deepEqual([(await mine()).last, (await mine()).failed.code, (await mine()).failed.name], [null, "signed_out", "דנה"]);
  await report("sent"); await report("send_failed");
  assert.deepEqual([(await mine()).last.name, (await mine()).failed], ["דנה", null], "sent stays sent");
  await report("ready", "l3:x"); assert.equal((await mine()).failed, null, "ready for the next lesson is not a failure");
  await report("unclear", "l2:x"); assert.deepEqual([(await mine()).last.name, (await mine()).failed.code], ["דנה", "unclear"]);

  await kvStore(env).put("meet:results", JSON.stringify({ a: { name: "דן", code: "unclear", at: Date.now() - 9000 }, b: { name: "דנה", code: "sent", at: Date.now() - 5000 } }));
  assert.deepEqual([(await mine()).last.name, (await mine()).failed], ["דנה", null], "an old failure is not shown after a link went out");
  await pc("POST", "/meet/report", { results: [{ key: "l4:x", name: "דנה", code: "sent" }, { key: "l5:x", name: "דן", code: "unclear" }] });
  assert.equal((await mine()).failed.name, "דן", "a failure is not hidden by a success of the same minute");

  for (const [method, path] of [["GET", "/me/meet"], ["PUT", "/me/meet/device"]]) assert.equal((await call("someone", method, path, method === "PUT" ? {} : undefined)).status, 404);
  for (const bad of [null, {}, { results: "x" }, { results: [null, { key: 5, code: "sent" }] }]) assert.equal((await pc("POST", "/meet/report", bad)).status, 200, "a bad report changes nothing");
  assert.equal((await mine()).failed.code, "unclear");
});

test("a phone is listed for alerts until it signs out", async () => {
  const env = fresh(), call = await signedIn(env), phones = async () => (await call("owner", "GET", "/me/meet")).json.phones;
  const device = (id, sub) => call("owner", "PUT", "/me/meet/device", { id, sub }).then(r => r.status);
  const sub = { endpoint: "https://push.test/phone", keys: { p256dh: "x", auth: "y" } };
  assert.deepEqual([await device("device-123", sub), await phones()], [200, 1]);
  assert.deepEqual([await device("../x", sub), await device("device-456", { endpoint: "http://push.test" }), await phones()], [400, 400, 1]);
  assert.deepEqual([await device("device-123", null), await phones()], [200, 0]);
});

test("deleting the account deletes the Meet records, and another tutor's deletion does not", async () => {
  const env = fresh(), call = await signedIn(env), pc = machine(env), kept = async () => (await kvStore(env).list({ prefix: "meet:" })).keys.length;
  await pc("GET", "/meet/feed"); await pc("POST", "/meet/report", { results: [{ key: "l1:x", name: "דנה", code: "sent" }] });
  await signedIn(env, "someone"); await call("someone", "DELETE", "/me");
  assert.equal(await kept(), 2);
  await call("owner", "DELETE", "/me");
  assert.equal(await kept(), 0);
});
