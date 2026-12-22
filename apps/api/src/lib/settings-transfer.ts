import { createCipheriv, createPublicKey, publicEncrypt, randomBytes } from "node:crypto";

/**
 * TEMPORARY: moves this app's settings from Vercel to the Google Cloud site.
 * Delete this file and /api/cron/settings-export once the move is done.
 *
 * The settings are encrypted to the public key below. Its private half exists
 * only in the owner's Google Cloud project (Secret Manager, SITE_IMPORT_KEY),
 * so what this returns is unreadable to anyone else. The reader is
 * cloud/import-settings.mjs in sehejsharm/employee-management.
 *
 * Off (404) without a key, outside the live Vercel site, and after END.
 */
export const TRANSFER_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAtmRLjGmvm+fJbcO5drV0
nBpIqqGYRDicg4MOUpel0ekR9o6r1xtMgfuI+kX/VxfKzUbt6LoEJZ0KqpdWO8G5
c3fN8VS0huAundt3acJDClvBA8HE7JrxhKkkkMUd9jM5QrYKp6BqQ+1KJz+ws6Ku
0yQu95kWX8d06poGcKvTt5GIPHUN9ihdHfEwVxH6JHGvQL5OMFCG+mdBMnoZQX7e
v57KzLSg+48ISMOT2TozRAONG4L6Xx8zbzpboey3G0IBOag9Tsqt2bx7NrN4ZOs3
Hqimuyl5eV/1wvY8mcbEbTNsvfXNkC8YT8I0u8Wn1Ww/poprXf0ScAXnRr3j5N9k
mGd2jbrwmgbgOf7UKFG2URSNxE6UDmw73ZFKq8fN3n36OZhCbytUWISJYO4xkWQo
0g7kCbWOro6+14vs4FyR4YbKJGZ1NdJ6CeExZa7szPKm5UhRs3Zlek1ab4y7ktoP
zVafPJyuXi560phzK/GxzAme4XE3YGOVnKH9HYGq9p1ZE+N4bBbTR8qKrWvDEEsf
Fi8vl/r+h9t0weHiXb9oyqSvHSgcdGeDIwD4BlkLALPKUwPZ9LmXwvMfugVFri4A
xjyMfeLO4sKExPnplyglwojwbs9lS1m6a5ietQryGn8/wg+lYpd9RcuBe4zh53Hi
tnwIs9J0OsavIV65jCkA7Z0CAwEAAQ==
-----END PUBLIC KEY-----`;
const END = Date.parse("2027-01-05T00:00:00Z");
const APP = "crm";
const NAMES = [
  "DATABASE_URL",
  "AI_PROVIDER",
  "GEMINI_API_KEY",
  "DEEPGRAM_API_KEY",
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
];

export function exportSettings(publicKey = TRANSFER_PUBLIC_KEY, now = Date.now()) {
  if (!publicKey || process.env.VERCEL_ENV !== "production" || now >= END) return null;
  const settings = Object.fromEntries(NAMES.map((name) => [name, process.env[name] ?? ""]));

  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(APP));
  const data = Buffer.concat([cipher.update(JSON.stringify(settings), "utf8"), cipher.final()]);
  return {
    app: APP,
    key: publicEncrypt({ key: createPublicKey(publicKey), oaepHash: "sha256" }, key).toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}
