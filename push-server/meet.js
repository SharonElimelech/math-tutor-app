import { meetings, onlineLessons } from "../src/meet.js";

// שיעורי אונליין. המחשב של בעל החשבון (MEET_OWNER_UID) מושך כל דקה מה לפתוח ומה לשלוח מתוך היומן
// שבחשבון, ומדווח מה נשלח. לחשבונות אחרים הנתיבים האלה לא קיימים.
// רשומות ב-kv, כותב אחד לכל אחת: "meet:seen" (הרשימה נמשכה), "meet:results" (הדיווחים),
// "meet:device:<id>" (טלפון שמקבל התראות).
const MIN = 60e3, DAY = 24 * 60 * MIN;
const CODES = new Set(["sent", "unclear", "no_phone", "no_whatsapp", "signed_out", "send_failed", "missed", "daily_cap"]);
const DEVICE = /^[\w-]{8,64}$/;

const clean = secret => String(secret ?? "").trim(); // סוד שנשמר מ-PowerShell מגיע עם BOM ושורה חדשה, ו-trim מוריד את שניהם
const digest = async text => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
async function isPc(req, env) {
  const secret = clean(env.MEET_PC_TOKEN);
  if (!secret) return false;
  const [a, b] = await Promise.all([digest((req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "")), digest(secret)]);
  return a.reduce((diff, x, i) => diff | (x ^ b[i]), 0) === 0;
}

const isOwner = (uid, env) => uid === clean(env.MEET_OWNER_UID);
async function calendar(env) {
  const row = await env.DB.prepare("SELECT data FROM user_data WHERE uid = ?1").bind(clean(env.MEET_OWNER_UID)).first();
  return row ? JSON.parse(row.data) : { students: [], lessons: [] };
}

// /meet/feed, /meet/report — המחשב, עם המפתח שלו
export async function meetRoute(req, url, env, kv, reply) {
  if (!await isPc(req, env)) return reply("unauthorized", 401);
  const json = body => Response.json(body, { headers: { "Cache-Control": "no-store" } });
  const now = Date.now();
  if (req.method === "GET" && url.pathname === "/meet/feed") {
    await kv.put("meet:seen", String(now));
    const data = await calendar(env);
    // הודעות (עם טלפונים) רק ליומיים הקרובים; פגישות לשבועיים, כדי שהמחשב יידע מתי להתעורר
    return json({ meetings: meetings(data, now, now + 14 * DAY), messages: onlineLessons(data, now - 30 * MIN, now + 2 * DAY) });
  }
  if (req.method === "POST" && url.pathname === "/meet/report") {
    const body = await req.json().catch(() => null);
    const before = await kv.get("meet:results", "json") || {};
    const results = Object.fromEntries(Object.entries(before).filter(([, r]) => r.at > now - 2 * DAY));
    for (const r of Array.isArray(body?.results) ? body.results.slice(0, 50) : []) {
      if (typeof r?.key !== "string" || !CODES.has(r.code)) continue;
      const key = r.key.slice(0, 120);
      if (Object.hasOwn(results, key) && results[key].code === "sent") continue; // נשלח זה סופי
      results[key] = { name: String(r.name || "").slice(0, 120), code: r.code, at: now };
    }
    await kv.put("meet:results", JSON.stringify(results));
    return json({ ok: true });
  }
  return reply("not found", 404);
}

// /me/meet* — בעל החשבון, מתוך האפליקציה. null = לא נמצא
export async function meetAccount(req, url, uid, env, kv, json, readBody) {
  if (!isOwner(uid, env)) return null;
  if (req.method === "GET" && url.pathname === "/me/meet") {
    const [seen, results, phones] = await Promise.all([kv.get("meet:seen", "json"), kv.get("meet:results", "json"), kv.list({ prefix: "meet:device:" })]);
    // מהחדש לישן; באותו דיווח, כישלון לפני הצלחה
    const all = Object.values(results || {}).sort((a, b) => b.at - a.at || (a.code === "sent") - (b.code === "sent"));
    const last = all.find(r => r.code === "sent") || null, failed = all[0]?.code === "sent" ? null : all[0] || null;
    return json({ seen, last: last && { name: last.name, at: last.at }, failed, phones: phones.keys.length });
  }
  if (req.method === "PUT" && url.pathname === "/me/meet/device") {
    const { id, sub } = await readBody() || {};
    const ok = sub === null || typeof sub?.endpoint === "string" && sub.endpoint.startsWith("https://") && sub.keys?.p256dh && sub.keys?.auth;
    if (!DEVICE.test(String(id)) || !ok) return json({ error: "bad device" }, 400);
    if (sub) await kv.put("meet:device:" + id, JSON.stringify(sub));
    else await kv.delete("meet:device:" + id);
    return json({ ok: true });
  }
  return null;
}

export async function forgetMeet(uid, env, kv) {
  if (!isOwner(uid, env)) return;
  for (const { name } of (await kv.list({ prefix: "meet:" })).keys) await kv.delete(name);
}
