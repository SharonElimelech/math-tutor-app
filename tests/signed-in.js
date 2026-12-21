// עזר לבדיקות של השרת: כניסה לחשבון עם אסימון חתום, והמחשב של שיעורי האונליין.
import worker from "../push-server/worker.js";
import { memoryEnv } from "./d1-memory.js";

export const PROJECT = "tutor-test";
const b64u = v => Buffer.from(JSON.stringify(v)).toString("base64url");
const google = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...await crypto.subtle.exportKey("jwk", google.publicKey), kid: "k1", alg: "RS256", use: "sig" };
// השרת מושך את המפתחות הציבוריים של Google — בבדיקה הוא מקבל את המפתח שלנו
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => String(url).includes("securetoken@system.gserviceaccount.com")
  ? Response.json({ keys: [jwk] }, { headers: { "Cache-Control": "max-age=3600" } })
  : realFetch(url, init);

export async function tokenFor(uid) {
  const t = Math.floor(Date.now() / 1000);
  const body = `${b64u({ alg: "RS256", kid: "k1" })}.${b64u({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: uid, iat: t, auth_time: t, exp: t + 3600 })}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", google.privateKey, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(sig).toString("base64url")}`;
}

export function client(env, ip = "1.1.1.1") {
  return async (uid, method, path, body) => {
    const headers = { "Content-Type": "application/json", "CF-Connecting-IP": ip };
    if (uid) headers.Authorization = `Bearer ${await tokenFor(uid)}`;
    const res = await worker.fetch(new Request("https://w.test" + path, { method, headers, body: body && JSON.stringify(body) }), env);
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* טקסט */ }
    return { status: res.status, json, text };
  };
}

// ----- שיעורי אונליין -----
export const fresh = (over = {}) => memoryEnv({ FIREBASE_PROJECT_ID: PROJECT, MEET_OWNER_UID: "owner", MEET_PC_TOKEN: "\uFEFFpc-key\r\n", ...over });
export const machine = (env, key = "pc-key") => async (method, path, body) => {
  const res = await worker.fetch(new Request("https://w.test" + path, { method, headers: { "CF-Connecting-IP": "2.2.2.2", ...(key !== null && { Authorization: `Bearer ${key}` }) }, body: body && JSON.stringify(body) }), env);
  return { status: res.status, json: await res.json().catch(() => null) };
};
export const inMinutes = n => {
  const [date, time] = new Date(Date.now() + n * 60e3).toLocaleString("sv-SE", { timeZone: "Asia/Jerusalem" }).split(" ");
  return { date, time: time.slice(0, 5) };
};
export const calendar = (...minutes) => ({
  students: [{ id: "s1", name: "דנה", studentPhone: "0521111111", meetLink: "https://meet.google.com/abc-defg-hij" }],
  lessons: minutes.map((n, i) => ({ id: `l${i + 1}`, studentId: "s1", ...inMinutes(n) })), settings: { meetAuto: true }
});
export const signedIn = async (env, uid = "owner", data = calendar(60)) => {
  const call = client(env);
  await call(uid, "PUT", "/me/data", { baseVersion: 0, data });
  return call;
};
