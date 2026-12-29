import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Launch tickets: the Workspace's signed, 60-second proof that it has just
 * signed someone in and that they may open the CRM. It sends them to
 * /crm/sso?launch=<ticket>. The format is defined by the Workspace in
 * src/lib/hub/ticket.ts (sehejsharm/employee-management); keep them in sync.
 *
 * Ticket: base64url(JSON payload) + "." + base64url(HMAC-SHA256(secret, that first part)).
 */
const MAX_TICKET_SECONDS = 120;

export interface Launch {
  employeeCode: string;
  name: string;
}

const sameText = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/**
 * The person a ticket names, or null unless it is a genuine, current ticket for
 * this use: "crm" signs someone in, "crm-access" only asks whether they have a
 * login. Neither works in place of the other.
 */
export function readLaunch(ticket: string, secret: string, use: "crm" | "crm-access" = "crm", now = Math.floor(Date.now() / 1000)): Launch | null {
  if (!secret) return null;
  const [body, sig, extra] = ticket.split(".");
  if (!body || !sig || extra !== undefined) return null;
  if (!sameText(sig, createHmac("sha256", secret).update(body).digest("base64url"))) return null;
  let p: { v?: unknown; app?: unknown; sub?: unknown; name?: unknown; iat?: unknown; exp?: unknown } | null;
  try {
    p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!p || p.v !== 1 || p.app !== use || typeof p.sub !== "string" || !p.sub) return null;
  if (typeof p.iat !== "number" || typeof p.exp !== "number") return null;
  if (p.exp <= now || p.iat > now + 30 || p.exp - p.iat > MAX_TICKET_SECONDS) return null;
  return { employeeCode: p.sub, name: typeof p.name === "string" ? p.name : p.sub };
}

const used = new Map<string, number>();

/** True the first time a ticket is seen. A ticket outlives its welcome in two minutes, so memory is enough. */
export function firstUse(ticket: string) {
  const now = Date.now();
  for (const [k, until] of used) if (until < now) used.delete(k);
  const key = createHash("sha256").update(ticket).digest("base64url");
  if (used.has(key)) return false;
  used.set(key, now + (MAX_TICKET_SECONDS + 30) * 1000);
  return true;
}
