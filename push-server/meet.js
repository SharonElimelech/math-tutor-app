import { cleanMeetLink, MEET_PROBLEMS, meetings, onlineLessons } from "../src/meet.js";
import { sendPush } from "./webpush.js";

// שיעורי אונליין. המחשב של בעל החשבון (MEET_OWNER_UID) מושך כל דקה מה לפתוח ומה לשלוח מתוך היומן
// שבחשבון, ומדווח מה נשלח. לחשבונות אחרים הנתיבים האלה לא קיימים.
// רשומות ב-kv, כותב אחד לכל אחת: "meet:seen" (הרשימה נמשכה), "meet:results" (הדיווחים),
// "meet:device:<id>" (טלפון שמקבל התראות), "meet:alerted" (על מה כבר נשלחה התראה),
// "meet:ready" (קישורים מוכנים לתלמידים חדשים, שהמחשב מסר), "meet:linked" (מי ואיזה קישור כבר טופלו).
const MIN = 60e3, DAY = 24 * 60 * MIN;
const CODES = new Set(["ready", "sent", "unclear", "no_phone", "no_whatsapp", "signed_out", "send_failed", "daily_cap"]);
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
  const row = await env.DB.prepare("SELECT data, version, updated_at FROM user_data WHERE uid = ?1").bind(clean(env.MEET_OWNER_UID)).first();
  return { data: row ? JSON.parse(row.data) : { students: [], lessons: [] }, version: row?.version, savedAt: row?.updated_at ?? 0 };
}

// נתונים שהגיעו בלי השדות של שיעורי האונליין, עם מה ששמור בהם בחשבון
export function keepMeet(data, { students, settings: { meetAuto, meetMessage } }) {
  const links = new Map(students.map(s => [s.id, s.meetLink]));
  return { ...data, students: data.students.map(s => ({ ...s, meetLink: links.get(s.id) })), settings: { ...data.settings, meetAuto, meetMessage } };
}

// /meet/feed, /meet/report, /meet/ready — המחשב, עם המפתח שלו
export async function meetRoute(req, url, env, kv, reply) {
  if (!await isPc(req, env)) return reply("unauthorized", 401);
  const json = body => Response.json(body, { headers: { "Cache-Control": "no-store" } });
  const now = Date.now();
  if (req.method === "GET" && url.pathname === "/meet/feed") {
    await kv.put("meet:seen", String(now));
    const { data } = await calendar(env);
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
  if (req.method === "POST" && url.pathname === "/meet/ready") {
    const { links } = await req.json().catch(() => null) ?? {}, all = await kv.get("meet:ready", "json") || {};
    for (const link of (Array.isArray(links) ? links.slice(0, 100) : []).map(cleanMeetLink)) if (link) all[link] ??= now;
    await kv.put("meet:ready", JSON.stringify(all));
    return json({ ready: (await readyLinks(kv, new Set((await kv.get("meet:linked", "json"))?.links), now)).length });
  }
  return reply("not found", 404);
}

// /me/meet* — בעל החשבון, מתוך האפליקציה. null = לא נמצא
export async function meetAccount(req, url, uid, env, kv, json, readBody) {
  if (!isOwner(uid, env)) return null;
  if (req.method === "GET" && url.pathname === "/me/meet") {
    const [seen, results, phones] = await Promise.all([kv.get("meet:seen", "json"), kv.get("meet:results", "json"), kv.list({ prefix: "meet:device:" })]);
    // מהחדש לישן; באותו דיווח, כישלון לפני הצלחה. ready = הכול מוכן לשיעור הבא, עוד לא תוצאה
    const all = Object.values(results || {}).filter(r => r.code !== "ready").sort((a, b) => b.at - a.at || (a.code === "sent") - (b.code === "sent"));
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

// לכל הטלפונים של בעל החשבון. true = הגיע לפחות לאחד. טלפון שכבר לא רשום יורד מהרשימה
async function tellPhones(env, kv, alert) {
  let heard = false;
  for (const { name } of (await kv.list({ prefix: "meet:device:" })).keys) {
    const status = await sendPush(await kv.get(name, "json"), alert, env).catch(() => 0);
    if (status === 404 || status === 410) await kv.delete(name);
    else if (status >= 200 && status < 300) heard = true;
  }
  return heard;
}

// ----- התראה לטלפון כשהקישור לא יצא -----
function alertFor({ key, name, code, early }) {
  const [title, body] = early ? [`הקישור אולי לא יישלח ל${name}`, `${MEET_PROBLEMS[code] ?? "המחשב לא מוכן. אולי הוא כבוי, בלי אינטרנט, או שכרום סגור."} השיעור ב-${key.slice(-5)}.`]
    : MEET_PROBLEMS[code] ? [`הקישור לא נשלח ל${name}`, `${MEET_PROBLEMS[code]} אפשר לשלוח ידנית.`]
    : [`לא בטוח שהקישור נשלח ל${name}`, code === "unclear" ? "כדאי להסתכל בצ'אט לפני ששולחים שוב." : "המחשב לא דיווח על שליחה. כדאי להסתכל בצ'אט לפני ששולחים."];
  return { title, body, tag: `meet-${key}`, url: `./?view=home&meet=${encodeURIComponent(key)}` };
}

// כל דקה. לכל שיעור לכל היותר שתי התראות: "first" לפני השיעור, כשהמחשב דיווח על בעיה או שדקה לפני השיעור
// עוד לא דיווח שהוא מוכן, ו-"last" כשהקישור לא יצא (המחשב מנסה עד 3 דקות אחרי ההתחלה) או שלא ברור אם יצא.
export async function watchLessons(env, kv, now = Date.now()) {
  const { data, savedAt } = await calendar(env), lessons = onlineLessons(data, now - 30 * MIN, now + 4 * MIN);
  if (!lessons.length) return;
  const [results, before] = await Promise.all([kv.get("meet:results", "json"), kv.get("meet:alerted", "json")]), alerted = {};
  for (const { key, name, start } of lessons) {
    const code = results?.[key]?.code, was = before?.[key];
    if (was) alerted[key] = was;
    const last = code !== "sent" && (code === "unclear" || now >= start + 3 * MIN);
    const first = now < start && (MEET_PROBLEMS[code] || !code && now >= start - MIN && savedAt < now - 3 * MIN);
    if (!(last ? was !== "last" : first && !was)) continue;
    if (await tellPhones(env, kv, alertFor({ key, name, code, early: !last }))) alerted[key] = last ? "last" : "first";
  }
  if (JSON.stringify(alerted) !== JSON.stringify(before ?? {})) await kv.put("meet:alerted", JSON.stringify(alerted));
}

// ----- קישור לתלמיד חדש -----
// חדר Meet נוצר רק בחשבון Google של המורה, לכן המחשב מוסר מראש קישורים מוכנים. Google מוחקת חדר שלא נכנסו אליו שנה.
const readyLinks = async (kv, given, now) => Object.entries(await kv.get("meet:ready", "json") || {})
  .filter(([link, made]) => !given.has(link) && made > now - 350 * DAY).map(([link]) => link);

const linkAlert = ({ id, name }, link, left) => ({
  tag: `meet-link-${id}`, url: "./?view=students",
  ...(link ? {
    title: `ל${name} יש עכשיו קישור Meet`,
    body: `הוא יישלח בוואטסאפ בשעת כל שיעור. למי שלא לומד אונליין מוחקים את הקישור בכרטיס.${left > 3 ? "" : ` קישורים מוכנים שנשארו לתלמידים חדשים: ${left}.`}`
  } : { title: `אין קישור Meet ל${name}`, body: "הקישורים המוכנים לתלמידים חדשים נגמרו. אפשר להדביק קישור בכרטיס התלמיד." })
});

// כל דקה: תלמיד חדש עם טלפון מקבל קישור מוכן, כמו שינוי שנשמר במכשיר אחר, והאפליקציה ממזגת אותו בסנכרון הבא.
// תלמיד מקבל פעם אחת, כדי שקישור שנמחק מהכרטיס יישאר מחוק. קישור ניתן פעם אחת, כי מי שמכיר אותו יכול להיכנס.
export async function linkNewStudents(env, kv, now = Date.now()) {
  const { data, version } = await calendar(env);
  if (data.settings?.meetAuto !== true) return;
  const before = await kv.get("meet:linked", "json"), told = [];
  const students = new Set(before?.students ?? data.students.map(s => s.id)); // בפעם הראשונה: מי שכבר באפליקציה הוא לא תלמיד חדש
  const links = new Set(before?.links);
  for (const s of data.students) if (s.meetLink) { students.add(s.id); links.add(s.meetLink); }

  const waiting = data.students.filter(s => !students.has(s.id) && (s.studentPhone || s.phone));
  if (waiting.length) {
    const ready = await readyLinks(kv, links, now), given = new Map(waiting.slice(0, ready.length).map((s, i) => [s.id, ready[i]]));
    if (given.size) {
      const text = JSON.stringify({ ...data, students: data.students.map(s => given.has(s.id) ? { ...s, meetLink: given.get(s.id) } : s) });
      const { meta } = await env.DB.prepare("UPDATE user_data SET data = ?2, version = version + 1, updated_at = ?3 WHERE uid = ?1 AND version = ?4")
        .bind(clean(env.MEET_OWNER_UID), text, now, version).run();
      if (!meta.changes) return; // האפליקציה שמרה בדיוק עכשיו: בדקה הבאה, מהנתונים החדשים
    }
    for (const s of waiting) {
      const link = given.get(s.id), known = before?.told.includes(s.id);
      if (link) { students.add(s.id); links.add(link); }
      const heard = !link && known || await tellPhones(env, kv, linkAlert(s, link, ready.length - given.size));
      if (!link && heard) told.push(s.id);
    }
  }
  const after = JSON.stringify({ students: [...students], links: [...links], told });
  if (after !== JSON.stringify(before)) await kv.put("meet:linked", after);
}

export async function forgetMeet(uid, env, kv) {
  if (!isOwner(uid, env)) return;
  for (const { name } of (await kv.list({ prefix: "meet:" })).keys) await kv.delete(name);
}
