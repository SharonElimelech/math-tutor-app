import assert from "node:assert/strict";
import test from "node:test";

import worker, { kvStore } from "../push-server/worker.js";
import { memoryEnv } from "./d1-memory.js";
import { PROJECT, client } from "./signed-in.js";

const snapshot = name => ({ students: [{ id: "s1", name }], lessons: [], settings: {} });

test("no valid login, no data; accounts off until Firebase is configured", async () => {
  const call = client(memoryEnv({ FIREBASE_PROJECT_ID: PROJECT }));
  assert.equal((await call(null, "GET", "/me/data")).status, 401);
  const bad = await worker.fetch(new Request("https://w.test/me/data", { headers: { Authorization: "Bearer x.y.z" } }), memoryEnv({ FIREBASE_PROJECT_ID: PROJECT }));
  assert.equal(bad.status, 401);
  assert.equal((await client(memoryEnv())("a", "GET", "/me/data")).status, 503);
});

test("each user sees only their own data, and a stale device cannot overwrite a newer save", async () => {
  const env = memoryEnv({ FIREBASE_PROJECT_ID: PROJECT }), call = client(env);
  assert.deepEqual((await call("alice", "GET", "/me/data")).json, { data: null, version: 0 });

  const first = await call("alice", "PUT", "/me/data", { baseVersion: 0, data: snapshot("דנה") });
  assert.equal(first.json.version, 1);
  const got = await call("alice", "GET", "/me/data");
  assert.equal(got.json.data.students[0].name, "דנה");
  assert.equal(got.json.version, 1);

  // מכשיר שני שעוד לא ראה את גרסה 1
  const stale = await call("alice", "PUT", "/me/data", { baseVersion: 0, data: snapshot("אחר") });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.version, 1);
  assert.equal(stale.json.data.students[0].name, "דנה", "the conflict returns the newer data to merge");
  assert.equal((await call("alice", "PUT", "/me/data", { baseVersion: 1, data: snapshot("דנה כהן") })).json.version, 2);

  // משתמש אחר: לא רואה ולא נוגע
  assert.deepEqual((await call("bob", "GET", "/me/data")).json, { data: null, version: 0 });
  await call("bob", "PUT", "/me/data", { baseVersion: 0, data: snapshot("של בוב") });
  assert.equal((await call("alice", "GET", "/me/data")).json.data.students[0].name, "דנה כהן");

  assert.equal((await call("alice", "PUT", "/me/data", { baseVersion: 2, data: { students: "x" } })).status, 400);
  assert.equal((await call("alice", "PUT", "/me/data", { baseVersion: -1, data: snapshot("x") })).status, 400);
});

test("the WhatsApp key belongs to one account and follows it to new devices", async () => {
  const env = memoryEnv({ FIREBASE_PROJECT_ID: PROJECT }), call = client(env);
  assert.equal((await call("alice", "GET", "/me/wa-key")).json.key, null, "no key until a device sends one");
  const k1 = "first-device-key-0000000000";
  await call("alice", "PUT", "/me/wa-key", { key: k1 });
  assert.equal((await call("alice", "GET", "/me/wa-key")).json.key, k1, "same key on every device");

  const existing = "85355c31-3a31-4551-96d9-60eaf8cdb161";
  assert.equal((await call("alice", "PUT", "/me/wa-key", { key: existing })).json.key, existing, "adopt the link already in the shortcut");
  assert.equal((await call("bob", "PUT", "/me/wa-key", { key: existing })).status, 409, "nobody else can claim it");
  assert.equal((await call("alice", "PUT", "/me/wa-key", { key: "short" })).status, 400);
});

test("deleting the account removes everything the server holds for it", async () => {
  const env = memoryEnv({ FIREBASE_PROJECT_ID: PROJECT }), call = client(env), kv = kvStore(env);
  await call("alice", "PUT", "/me/data", { baseVersion: 0, data: snapshot("דנה") });
  const key = "alice-wa-key-000000000000";
  await call("alice", "PUT", "/me/wa-key", { key });
  await kv.put("wa:" + key, "[]");
  await call("bob", "PUT", "/me/data", { baseVersion: 0, data: snapshot("של בוב") });

  assert.equal((await call("alice", "DELETE", "/me")).json.deleted, true);
  assert.deepEqual((await call("alice", "GET", "/me/data")).json, { data: null, version: 0 });
  assert.equal(await kv.get("wa:" + key), null);
  assert.equal((await call("bob", "GET", "/me/data")).json.version, 1, "other accounts untouched");
});

test("too many requests from one address are refused for a minute", async () => {
  const env = memoryEnv({ FIREBASE_PROJECT_ID: PROJECT }), call = client(env, "9.9.9.9");
  const codes = [];
  for (let i = 0; i < 31; i++) {
    const r = await worker.fetch(new Request("https://w.test/sync", { method: "POST", headers: { "CF-Connecting-IP": "9.9.9.9" }, body: JSON.stringify({ id: "device-123", items: [] }) }), env);
    codes.push(r.status);
  }
  assert.deepEqual([codes[0], codes[29], codes[30]], [200, 200, 429]);
  const other = await worker.fetch(new Request("https://w.test/sync", { method: "POST", headers: { "CF-Connecting-IP": "8.8.8.8" }, body: JSON.stringify({ id: "device-123", items: [] }) }), env);
  assert.equal(other.status, 200, "other addresses are not affected");
  assert.equal((await call("alice", "GET", "/me/data")).status, 200, "limits are per route");
});
