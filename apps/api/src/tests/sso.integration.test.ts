import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

/** Opening the CRM from the Workspace with a launch ticket, against the real app on an embedded Postgres. */

const SECRET = "test-hub-secret-0123456789abcdef";
let base = "";
let close: () => Promise<void>;
let db: typeof import("../db/index.js").db;

before(async () => {
  Object.assign(process.env, {
    PGLITE_DIR: mkdtempSync(path.join(tmpdir(), "crm-sso-")),
    SEED_DEMO: "false",
    FOCUS_REALM_HUB_SECRET: SECRET,
    IN_PROCESS_SCHEDULER: "false",
    DATABASE_URL: "",
  });
  const { createApp, ensureReady } = await import("../app.js");
  await ensureReady();
  ({ db } = await import("../db/index.js"));
  const { hashPassword } = await import("../lib/auth.js");
  const add = (code: string, role: string, status: string, mustChange: boolean, hash: string) =>
    db.query(
      `insert into crm_users (employee_code, full_name, role, status, must_change_password, password_hash, source) values ($1, $1, $2, $3, $4, $5, 'manual')`,
      [code, role, status, mustChange, hash],
    );
  const hash = await hashPassword("one-time-password");
  await add("FR-0001", "founder", "active", false, hash);
  await add("FR-0016", "sales_rep", "active", true, hash);
  await add("FR-0017", "sales_rep", "offboarded", false, hash);
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = async () => {
    server.close();
    await db.close();
  };
});
after(async () => close?.());

let n = 0;
function ticket(over: Record<string, unknown> = {}, secret = SECRET) {
  const iat = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({ v: 1, app: "crm", sub: "FR-0001", name: `P${n++}`, role: "MEMBER", iat, exp: iat + 60, ...over })).toString("base64url");
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}
const post = (url: string, body: unknown) =>
  fetch(`${base}/api/auth/${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const sso = (launch: string) => post("sso", { launch });

test("a genuine ticket signs the person in with their CRM role", async () => {
  const res = await sso(ticket());
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as any).user.portal, "founder");
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  assert.equal((await fetch(`${base}/api/auth/me`, { headers: { cookie } })).status, 200);
});

test("the ticket's role never raises CRM access", async () => {
  const res = await sso(ticket({ sub: "FR-0016", role: "FOUNDER" }));
  assert.equal(((await res.json()) as any).user.role, "sales_rep");
});

test("a ticket works once", async () => {
  const t = ticket();
  assert.equal((await sso(t)).status, 200);
  assert.equal((await sso(t)).status, 401);
});

test("forged, expired, long-lived and other apps' tickets are refused", async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const t of [
    ticket({}, "wrong-secret"),
    ticket({ iat: now - 120, exp: now - 60 }),
    ticket({ exp: now + 86_400 }),
    ticket({ app: "hr" }),
    "nonsense",
    `${ticket()}.x`,
  ]) assert.equal((await sso(t)).status, 401);
});

test("people without an active CRM login stay out", async () => {
  assert.equal((await sso(ticket({ sub: "FR-9999" }))).status, 403);
  assert.equal((await sso(ticket({ sub: "FR-0017" }))).status, 403);
});

test("a first visit skips the password change and retires the one-time password", async () => {
  await db.query(`update crm_users set must_change_password = true, password_hash = (select password_hash from crm_users where employee_code = 'FR-0001') where employee_code = 'FR-0016'`);
  assert.equal((await post("login", { login: "FR-0016", password: "one-time-password" })).status, 200);
  const res = await sso(ticket({ sub: "FR-0016" }));
  assert.equal(((await res.json()) as any).user.must_change_password, false);
  assert.equal((await post("login", { login: "FR-0016", password: "one-time-password" })).status, 401);
  // A password someone chose themselves keeps working.
  assert.equal((await post("login", { login: "FR-0001", password: "one-time-password" })).status, 200);
});

test("the Workspace can ask who has an active login, and that question signs nobody in", async () => {
  const ask = async (sub: string) => {
    const res = await post("access", { ticket: ticket({ app: "crm-access", sub }) });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("set-cookie"), null);
    return ((await res.json()) as any).access;
  };
  assert.equal(await ask("fr-0016"), true);
  assert.equal(await ask("FR-0017"), false); // offboarded
  assert.equal(await ask("FR-9999"), false); // never added
  assert.equal((await post("access", { ticket: ticket() })).status, 401);
  assert.equal((await post("access", { ticket: ticket({ app: "crm-access" }, "wrong-secret") })).status, 401);
  assert.equal((await sso(ticket({ app: "crm-access" }))).status, 401);
});
