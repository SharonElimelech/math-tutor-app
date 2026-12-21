// שליחת web push. בלי תוכן: דחיפה ריקה שמעירה את ה-service worker. עם תוכן: מוצפן למפתח של הטלפון
// (RFC 8291, aes128gcm), כך ששירות ההתראות שבדרך לא יכול לקרוא שמות של תלמידים.
const enc = new TextEncoder();
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const bytes = text => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const join = (...parts) => new Uint8Array(parts.flatMap(part => [...part]));

async function vapidAuth(endpoint, env) {
  const key = await crypto.subtle.importKey(
    "jwk", JSON.parse(env.VAPID_PRIVATE_JWK.replace(/^\uFEFF/, "")), // strip BOM: secret was stored with a UTF-8 BOM that broke JSON.parse
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]
  );
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = b64u(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: "mailto:aruitkh11@gmail.com"
  })));
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${payload}`)
  );
  return `vapid t=${head}.${payload}.${b64u(sig)}, k=${env.VAPID_PUBLIC_KEY}`;
}

async function hkdf(salt, secret, info, length) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

export async function encryptPush(text, { p256dh, auth }) {
  const P256 = { name: "ECDH", namedCurve: "P-256" }, theirs = bytes(p256dh), salt = crypto.getRandomValues(new Uint8Array(16));
  const { publicKey, privateKey } = await crypto.subtle.generateKey(P256, true, ["deriveBits"]);
  const ours = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", theirs, P256, false, []) }, privateKey, 256);
  const secret = await hkdf(bytes(auth), shared, join(enc.encode("WebPush: info\0"), theirs, ours), 32);
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, secret, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(salt, secret, enc.encode("Content-Encoding: nonce\0"), 12);
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, join(enc.encode(text), [2])); // 2 = הרשומה האחרונה
  return join(salt, [0, 0, 16, 0], [ours.length], ours, new Uint8Array(sealed)); // 0,0,16,0 = גודל רשומה 4096
}

// מחזיר את קוד התשובה. 404/410 = המנוי כבר לא קיים
export async function sendPush(sub, payload, env) {
  const body = payload && await encryptPush(JSON.stringify(payload), sub.keys);
  const { status } = await fetch(sub.endpoint, {
    method: "POST", body,
    headers: { TTL: "3600", Urgency: "high", Authorization: await vapidAuth(sub.endpoint, env), ...(body && { "Content-Encoding": "aes128gcm" }) }
  });
  return status;
}
