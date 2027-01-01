import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

/** What happens when something goes wrong: nobody is signed out, nothing is done twice, nothing is forgotten. */

let base = "";
let founder = "";
let rep = "";
let head = "";
let close: () => Promise<void>;
let db: typeof import("../db/index.js").db;

async function call(cookie: string, method: string, url: string, body?: unknown) {
  const r = await fetch(`${base}${url}`, {
    method,
    headers: { "Content-Type": "application/json", cookie },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
}

before(async () => {
  Object.assign(process.env, {
    PGLITE_DIR: mkdtempSync(path.join(tmpdir(), "crm-robust-")),
    SEED_DEMO: "false",
    IN_PROCESS_SCHEDULER: "false",
    DATABASE_URL: "",
  });
  const { createApp, ensureReady } = await import("../app.js");
  await ensureReady();
  ({ db } = await import("../db/index.js"));
  const { COOKIE, signSession } = await import("../lib/auth.js");
  const add = async (code: string, role: string) => {
    const u = await db.one(
      `insert into crm_users (employee_code, full_name, role, status, must_change_password, source) values ($1, $1, $2, 'active', false, 'manual') returning id, token_version`,
      [code, role],
    );
    return `${COOKIE}=${signSession(u)}`;
  };
  [founder, rep, head] = [await add("FR-0001", "founder"), await add("FR-0002", "sales_rep"), await add("FR-0003", "sales_head")];
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = async () => {
    server.close();
    await db.close();
  };
});
after(async () => close?.());

test("a database failure is an error, not a sign-out", async () => {
  const original = db.maybe;
  db.maybe = async () => {
    throw new Error("connection terminated unexpectedly");
  };
  const r = await call(founder, "GET", "/api/auth/me").finally(() => (db.maybe = original));
  assert.equal(r.status, 500);
  assert.equal((await call(founder, "GET", "/api/auth/me")).status, 200);
  assert.equal((await call("fr_crm=tampered", "GET", "/api/auth/me")).status, 401);
});

test("a hand-logged batch is saved whole or not at all", async () => {
  const mine = (await call(rep, "POST", "/api/contacts", { full_name: "Mine", phone: "9810000011" })).json.contact.id;
  const theirs = (await call(founder, "POST", "/api/contacts", { full_name: "Theirs", phone: "9810000012" })).json.contact.id;
  const entries = [mine, theirs].map((contactId) => ({ contactId, outcome: "no_answer" }));
  assert.equal((await call(rep, "POST", "/api/calls/manual", { entries })).status, 403);
  assert.equal((await db.one(`select count(*)::int as n from crm_calls`)).n, 0);
  assert.equal((await call(rep, "POST", "/api/calls/manual", { entries: [entries[0]] })).json.logged, 1);
});

test("values that aren't valid, and broken requests, are the sender's error", async () => {
  assert.equal((await call(founder, "GET", "/api/calls?from=not-a-date")).status, 400);
  assert.equal((await call(founder, "POST", "/api/tasks", "{broken")).status, 400);
});

test("only founders change a founder's details", async () => {
  const id = (await db.one(`select id from crm_users where employee_code = 'FR-0001'`)).id;
  assert.equal((await call(head, "PATCH", `/api/users/${id}`, { email: "someone@else.test" })).status, 403);
  assert.equal((await call(founder, "PATCH", `/api/users/${id}`, { title: "Co-founder" })).status, 200);
});

test("the day's reports run once, and a failed run is tried again", async () => {
  const { maybeRunDailyReports } = await import("../services/scheduler.js");
  const original = db.many;
  db.many = async () => {
    throw new Error("connection terminated unexpectedly");
  };
  await assert.rejects(maybeRunDailyReports({ ignoreTime: true }).finally(() => (db.many = original)));
  const both = await Promise.all([maybeRunDailyReports({ ignoreTime: true }), maybeRunDailyReports({ ignoreTime: true })]);
  assert.equal(both.filter(Boolean).length, 1);
});

test("an old recording that can't be deleted yet is not forgotten", async () => {
  const { runMaintenance } = await import("../services/scheduler.js");
  const { storage } = await import("../services/storage.js");
  const { putSetting, getSetting } = await import("../services/settings.js");
  const user = (await db.one(`select id from crm_users where employee_code = 'FR-0001'`)).id;
  await putSetting("telephony", { ...(await getSetting("telephony")), retentionDays: 30 }, user);
  const k = await db.one(`update crm_calls set recording_path = 'x/old.mp3', recording_status = 'uploaded', started_at = now() - interval '90 days' returning id`);
  const path = async () => (await db.one(`select recording_path from crm_calls where id = $1`, [k.id])).recording_path;
  const original = storage.remove;
  storage.remove = async () => {
    throw new Error("storage is down");
  };
  await runMaintenance().finally(() => (storage.remove = original));
  assert.equal(await path(), "x/old.mp3");
  await db.query(`update crm_settings set value = value - 'lastRetention' where key = '_scheduler'`);
  await runMaintenance();
  assert.equal(await path(), null);
});

test("a job that is cut off every time ends as failed", async () => {
  const { reclaimAbandoned } = await import("../services/jobs.js");
  const add = (attempts: number) =>
    db.one(`insert into crm_jobs (kind, payload, status, attempts, max_attempts, locked_at) values ('test', '{}', 'running', $1, 5, now() - interval '1 hour') returning id`, [attempts]);
  const [worn, fresh] = [await add(5), await add(1)];
  await reclaimAbandoned();
  const status = async (id: string) => (await db.one(`select status from crm_jobs where id = $1`, [id])).status;
  assert.equal(await status(worn.id), "failed");
  assert.equal(await status(fresh.id), "queued");
});

test("exported text can't run as a spreadsheet formula", async () => {
  const { cell } = await import("../routes/exports.js");
  assert.equal(cell("=1+1"), "'=1+1");
  assert.equal(cell('=HYPERLINK("http://x","y")'), `"'=HYPERLINK(""http://x"",""y"")"`);
  assert.equal(cell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(cell("-2+cmd"), "'-2+cmd");
  assert.equal(cell("+91 98100 00001"), "+91 98100 00001");
  assert.equal(cell(-5), "-5");
});
