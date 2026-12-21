import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { encryptPush } from "../push-server/webpush.js";
import { example, open, phone } from "./phone.js";

test("a phone can read what we encrypt, by the standard's own example", async () => {
  assert.equal(open(example), "When I grow up, I want to be a watermelon");
  const [one, two] = await Promise.all([1, 2].map(() => encryptPush("הקישור לא נשלח לדנה 😊", phone)));
  assert.deepEqual([open(one), open(two)], ["הקישור לא נשלח לדנה 😊", "הקישור לא נשלח לדנה 😊"]);
  assert.notDeepEqual(one.slice(0, 16), two.slice(0, 16), "a new salt every time");
  assert.notDeepEqual(one.slice(21, 86), two.slice(21, 86), "a new key every time");
});

test("a push with text shows it; an empty push still shows the cached reminder", async () => {
  const shown = [], on = {};
  const self = { addEventListener: (type, f) => { on[type] = f; }, registration: { showNotification: async (title, o) => { shown.push([title, o.body, o.tag, o.data.url]); } } };
  vm.runInNewContext(readFileSync(new URL("../service-worker.js", import.meta.url), "utf8"), { self, caches: { open: async () => ({ match: async () => undefined }) } });
  const fire = data => { let done; on.push({ data, waitUntil: p => { done = p; } }); return done; };
  await fire({ json: () => ({ title: "הקישור לא נשלח לדנה", body: "סיבה", tag: "meet-k", url: "./?meet=k" }) });
  await fire(null);
  await fire({ json: () => { throw new SyntaxError(); } });
  const cached = ["המורה שלי", "יש תזכורת ממתינה באפליקציה", undefined, "./"];
  assert.deepEqual(shown, [["הקישור לא נשלח לדנה", "סיבה", "meet-k", "./?meet=k"], cached, cached]);
});
