import { Router } from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { db } from "../db/index.js";
import { env } from "../env.js";
import {
  clearSessionCookie, hashPassword, portalOf, setSessionCookie, signSession, USER_COLUMNS, verifyPassword, type AuthUser,
} from "../lib/auth.js";
import { badRequest, HttpError, parse } from "../lib/http.js";
import { firstUse, readLaunch } from "../lib/launch.js";
import { audit } from "../lib/record.js";
import { activeModel, aiConfigured } from "../services/analysis.js";
import { emailConfigured } from "../services/email.js";
import { getSetting } from "../services/settings.js";
import { activeProvider } from "../services/telephony/index.js";
import { transcriptionConfigured } from "../services/transcription.js";

export const authRouter = Router();

// Simple in-memory brute-force guard: 8 failed attempts per login ID per 15 minutes.
const failures = new Map<string, { n: number; until: number }>();

/** The onboarding guide shows on each of the first GUIDE_LOGINS sign-ins, until "never show again". */
export const GUIDE_LOGINS = 12;
const GUIDE_ROLES = ["sales_rep", "sales_head", "legion"];

function present(u: AuthUser) {
  const { token_version: _tv, login_count, guide_seen_at_login, guide_never, ...rest } = u;
  const signIn = Math.max(1, login_count ?? 0);
  return {
    ...rest,
    portal: portalOf(u.role),
    guide: {
      show: GUIDE_ROLES.includes(u.role) && !guide_never && signIn <= GUIDE_LOGINS && (guide_seen_at_login ?? 0) < signIn,
      signIn,
      limit: GUIDE_LOGINS,
      never: Boolean(guide_never),
    },
  };
}

authRouter.post("/login", async (req, res) => {
  const body = parse(z.object({ login: z.string().min(1).max(200), password: z.string().min(1).max(200) }), req.body);
  const key = body.login.trim().toLowerCase();
  const f = failures.get(key);
  if (f && f.n >= 8 && f.until > Date.now()) throw new HttpError(429, "Too many attempts. Try again in a few minutes.");

  // Employee ID is the login (as in the HR console). Email also works when it's unique.
  const users = await db.many<AuthUser & { password_hash: string | null }>(
    `select ${USER_COLUMNS}, password_hash from crm_users where upper(employee_code) = upper($1) or lower(email) = lower($1)`,
    [body.login.trim()],
  );
  const user = users.length === 1 ? users[0] : users.find((u) => u.employee_code.toUpperCase() === body.login.trim().toUpperCase());
  const ok = user && (await verifyPassword(body.password, user.password_hash));
  if (!user || !ok) {
    failures.set(key, { n: (f?.until ?? 0) > Date.now() ? (f!.n + 1) : 1, until: Date.now() + 15 * 60_000 });
    throw new HttpError(401, "That employee ID or password isn't right");
  }
  if (user.status !== "active") throw new HttpError(403, user.status === "offboarded" ? "This account has been offboarded" : "This account is inactive — talk to your sales head");
  failures.delete(key);
  const counted = await db.one<{ login_count: number }>(
    `update crm_users set last_login_at = now(), last_active_at = now(), login_count = login_count + 1 where id = $1 returning login_count`,
    [user.id],
  );
  user.login_count = counted.login_count;
  setSessionCookie(res, signSession(user));
  await audit({ id: user.id, label: user.full_name }, "auth.login", "user", user.id, { ip: req.ip });
  const { password_hash: _ph, ...safe } = user;
  res.json({ user: present(safe as AuthUser) });
});

/**
 * Opened from the Workspace: a signed launch ticket stands in for the password.
 * The CRM still decides who has access and what they can do; the ticket only
 * says who they are.
 */
authRouter.post("/sso", async (req, res) => {
  const { launch } = parse(z.object({ launch: z.string().min(1).max(4000) }), req.body);
  if (!env.hubSecret) throw new HttpError(403, "Opening the CRM from the Workspace isn't set up here. Sign in with your CRM password.");
  const person = readLaunch(launch, env.hubSecret);
  if (!person || !firstUse(launch)) throw new HttpError(401, "That link has expired. Open the CRM from the Workspace again.");

  const user = await db.maybe<AuthUser>(`select ${USER_COLUMNS} from crm_users where upper(employee_code) = upper($1)`, [person.employeeCode]);
  if (!user) throw new HttpError(403, `${person.employeeCode} doesn't have a CRM login yet. Ask a founder to add you in People & Access.`);
  if (user.status !== "active") throw new HttpError(403, user.status === "offboarded" ? "This account has been offboarded" : "This account is inactive — talk to your sales head");

  // Someone who never replaced their one-time password doesn't need one now:
  // the Workspace vouches for them, so the one-time password is switched off.
  const u = await db.one<AuthUser>(
    `update crm_users set last_login_at = now(), last_active_at = now(), login_count = login_count + 1,
       password_hash = case when must_change_password then null else password_hash end, must_change_password = false
     where id = $1 returning ${USER_COLUMNS}`,
    [user.id],
  );
  setSessionCookie(res, signSession(u));
  await audit({ id: u.id, label: u.full_name }, "auth.login", "user", u.id, { ip: req.ip, via: "workspace" });
  res.json({ user: present(u) });
});

/**
 * The Workspace asks whether to show someone the CRM: yes for anyone with an
 * active login here, whatever their department. Signs nobody in.
 */
authRouter.post("/access", async (req, res) => {
  const { ticket } = parse(z.object({ ticket: z.string().min(1).max(4000) }), req.body);
  const person = readLaunch(ticket, env.hubSecret, "crm-access");
  if (!person) throw new HttpError(401, "That request isn't from the Workspace.");
  const user = await db.maybe(`select 1 from crm_users where upper(employee_code) = upper($1) and status = 'active'`, [person.employeeCode]);
  res.set("Cache-Control", "no-store").json({ access: Boolean(user) });
});

const sameSecret = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

const noFounderYet = async () => !(await db.maybe(`select 1 from crm_users where role = 'founder' limit 1`));

/**
 * First-run setup: on a CRM with no founder yet, the first founder creates
 * their own login from the sign-in page with SETUP_CODE (set in Vercel) and
 * their FR number from Workspace. Everyone else is added from there: other
 * founders and Legion in People & Access, the sales team by the HR console.
 */
authRouter.post("/setup", async (req, res) => {
  const body = parse(
    z.object({
      code: z.string().min(1).max(200),
      employee_code: z.string().trim().min(2, "Enter your FR number").max(20),
      full_name: z.string().trim().min(2, "Enter your full name").max(120),
      email: z.string().trim().email().optional().nullable(),
      title: z.string().trim().max(120).optional().nullable(),
      password: z.string().min(10, "Use at least 10 characters").max(200),
    }),
    req.body,
  );
  if (!env.setupCode) throw new HttpError(403, "Set SETUP_CODE in the CRM's environment variables first, then redeploy");
  const f = failures.get("setup");
  if (f && f.n >= 8 && f.until > Date.now()) throw new HttpError(429, "Too many attempts. Try again in a few minutes.");
  if (!sameSecret(body.code.trim(), env.setupCode)) {
    failures.set("setup", { n: (f?.until ?? 0) > Date.now() ? f!.n + 1 : 1, until: Date.now() + 15 * 60_000 });
    throw new HttpError(401, "That setup code isn't right");
  }
  failures.delete("setup");
  const hash = await hashPassword(body.password);
  const u = await db.tx(async (q) => {
    // Serialise concurrent attempts so only one first founder can ever exist.
    if (db.kind === "postgres") await q.query(`select pg_advisory_xact_lock(727275)`);
    if (await db.maybe(`select 1 from crm_users where role = 'founder' limit 1`, [], q)) {
      throw new HttpError(409, "The CRM is already set up — sign in, or ask a founder to add you in People & Access");
    }
    const code = body.employee_code.toUpperCase();
    if (await db.maybe(`select 1 from crm_users where upper(employee_code) = $1`, [code], q)) throw badRequest(`${code} is already someone's login`);
    return db.one<AuthUser>(
      `insert into crm_users (employee_code, email, full_name, role, title, password_hash, must_change_password, source)
       values ($1, $2, $3, 'founder', $4, $5, false, 'manual') returning ${USER_COLUMNS}`,
      [code, body.email || null, body.full_name, body.title || null, hash],
      q,
    );
  });
  await db.query(`update crm_users set last_login_at = now(), last_active_at = now() where id = $1`, [u.id]);
  setSessionCookie(res, signSession(u));
  await audit({ id: u.id, label: u.full_name }, "auth.setup_first_founder", "user", u.id, { ip: req.ip });
  res.json({ user: present(u) });
});

authRouter.post("/logout", async (req, res) => {
  if (req.user) {
    await db.query(`update crm_users set last_active_at = now() - interval '4 minutes' where id = $1`, [req.user.id]).catch(() => {});
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

authRouter.get("/me", async (req, res) => {
  if (!req.user) throw new HttpError(401, "Please sign in");
  res.json({ user: present(req.user) });
});

/** The person watched the onboarding guide to the end (optionally: never show it again). */
authRouter.post("/guide", async (req, res) => {
  if (!req.user) throw new HttpError(401, "Please sign in");
  const body = parse(z.object({ neverAgain: z.boolean().optional() }), req.body);
  const u = await db.one<AuthUser>(
    `update crm_users set guide_seen_at_login = greatest(login_count, 1), guide_never = guide_never or $2
     where id = $1 returning ${USER_COLUMNS}`,
    [req.user.id, Boolean(body.neverAgain)],
  );
  await audit({ id: u.id, label: u.full_name }, body.neverAgain ? "guide.never" : "guide.watched", "user", u.id, { signIn: u.login_count });
  res.json({ user: present(u) });
});

authRouter.post("/change-password", async (req, res) => {
  if (!req.user) throw new HttpError(401, "Please sign in");
  const body = parse(
    z.object({ current: z.string().min(1), next: z.string().min(10, "Use at least 10 characters").max(200) }),
    req.body,
  );
  const row = await db.one(`select password_hash from crm_users where id = $1`, [req.user.id]);
  if (!(await verifyPassword(body.current, row.password_hash))) throw badRequest("Your current password isn't right");
  if (body.current === body.next) throw badRequest("Pick a password you haven't used here");
  const u = await db.one<AuthUser>(
    `update crm_users set password_hash = $2, must_change_password = false, token_version = token_version + 1, updated_at = now()
     where id = $1 returning ${USER_COLUMNS}`,
    [req.user.id, await hashPassword(body.next)],
  );
  setSessionCookie(res, signSession(u));
  await audit({ id: u.id, label: u.full_name }, "auth.password_changed", "user", u.id);
  res.json({ user: present(u) });
});

authRouter.patch("/profile", async (req, res) => {
  if (!req.user) throw new HttpError(401, "Please sign in");
  const body = parse(z.object({ phone: z.string().max(30).optional(), email: z.string().email().optional() }), req.body);
  const u = await db.one<AuthUser>(
    `update crm_users set phone = coalesce($2, phone), email = coalesce($3, email), updated_at = now() where id = $1 returning ${USER_COLUMNS}`,
    [req.user.id, body.phone ?? null, body.email ?? null],
  );
  res.json({ user: present(u) });
});

/** Public: what the sign-in page and the app shell need to know. */
authRouter.get("/meta", async (_req, res) => {
  const t = await getSetting("telephony");
  const demo = env.demoLogins
    ? await db.many(
        `select employee_code, full_name, role, title, avatar_hue from crm_users where source = 'seed' and status = 'active'
         order by case role when 'founder' then 0 when 'sales_head' then 1 when 'legion' then 2 else 3 end, full_name limit 12`,
      )
    : [];
  res.json({
    demoLogins: demo,
    demoPassword: env.demoLogins && demo.length ? "focus-realm-demo" : null,
    telephonyMode: t.mode,
    bridgeReady: Boolean(activeProvider()),
    aiConfigured: aiConfigured(),
    aiProvider: aiConfigured() ? env.aiProvider : null,
    aiModel: activeModel() || null,
    transcriptionConfigured: transcriptionConfigured(),
    deepgramConfigured: Boolean(env.deepgramApiKey),
    emailConfigured: emailConfigured(),
    storage: env.storageDriver,
    // No founder yet: the sign-in page offers first-run setup instead.
    setupNeeded: await noFounderYet(),
    setupEnabled: Boolean(env.setupCode),
    // Served on the Focus Realm website: offer the Workspace sign-in.
    workspaceSignIn: Boolean(env.hubSecret),
    database: env.databaseUrl ? "postgres" : "embedded",
  });
});
