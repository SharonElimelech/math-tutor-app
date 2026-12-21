// עזר לבדיקות: הטלפון שבדוגמה של תקן ההצפנה (RFC 8291, סעיף 5), עם המפתח הסודי שלו, כדי לקרוא מה שהשרת שלח.
import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";

const bytes = text => Buffer.from(text, "base64url"), SECRET = bytes("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94");
export const phone = { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };
export const example = bytes("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");

export function open(sealed) {
  const body = Buffer.from(sealed), salt = body.subarray(0, 16), sender = body.subarray(21, 21 + body[20]), data = body.subarray(21 + body[20]);
  const ecdh = createECDH("prime256v1"); ecdh.setPrivateKey(SECRET);
  const secret = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(sender), bytes(phone.auth), Buffer.concat([Buffer.from("WebPush: info\0"), bytes(phone.p256dh), sender]), 32));
  const part = (name, length) => Buffer.from(hkdfSync("sha256", secret, salt, `Content-Encoding: ${name}\0`, length));
  const box = createDecipheriv("aes-128-gcm", part("aes128gcm", 16), part("nonce", 12)); box.setAuthTag(data.subarray(-16));
  const text = Buffer.concat([box.update(data.subarray(0, -16)), box.final()]);
  if (text.at(-1) !== 2 || body.readUInt32BE(16) < data.length) throw new Error("not one last record");
  return text.subarray(0, -1).toString();
}
