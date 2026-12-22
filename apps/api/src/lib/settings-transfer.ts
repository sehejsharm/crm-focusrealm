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
export const TRANSFER_PUBLIC_KEY = "";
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
