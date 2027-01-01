import cron from "node-cron";
import { db, json } from "../db/index.js";
import { pruneEvents } from "../lib/bus.js";
import { drain } from "./jobs.js";
import { env } from "../env.js";
import { todayLocal } from "../lib/time.js";
import { runDailyReports } from "./reports.js";
import { getSetting } from "./settings.js";
import { storage } from "./storage.js";
import { escalateOverdue, sendDueReminders } from "./tasks.js";
import { STALE_SQL } from "./contacts.js";
import { notify } from "../lib/record.js";
import { autoTopUp } from "./allocation.js";

/**
 * Time-based work: task reminders every minute, overdue escalation, the
 * end-of-day report run at the founders' chosen time (IST by default), and
 * recording retention. Runs in-process; set IN_PROCESS_SCHEDULER=false and
 * call /api/cron/* instead when an external scheduler is preferred.
 */

async function state(): Promise<{ lastRetention?: string }> {
  const r = await db.maybe(`select value from crm_settings where key = '_scheduler'`);
  return (r?.value as any) ?? {};
}

async function saveState(s: Record<string, unknown>) {
  await db.query(
    `insert into crm_settings (key, value) values ('_scheduler', $1::jsonb)
     on conflict (key) do update set value = crm_settings.value || excluded.value, updated_at = now()`,
    [json(s)],
  );
}

function localHHMM(tz: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
}

export async function maybeRunDailyReports(opts: { ignoreTime?: boolean } = {}) {
  const s = await getSetting("reports");
  if (!s.enabled) return null;
  const today = todayLocal(new Date(), s.timezone);
  if (!opts.ignoreTime && localHHMM(s.timezone) < s.time) return null;
  if (!(await claimDay("lastReportDate", today))) return null;
  console.log(`[scheduler] end-of-day run for ${today}`);
  return runDailyReports(today).catch((e) => releaseDay("lastReportDate", today, e));
}

/** Takes today's run of a daily job. False when it already ran, or is running on another instance. */
async function claimDay(key: "lastReportDate" | "lastAutoTopUp", today: string) {
  return Boolean(
    await db.maybe(
      `insert into crm_settings (key, value) values ('_scheduler', jsonb_build_object($1::text, $2::text))
       on conflict (key) do update set value = crm_settings.value || excluded.value, updated_at = now()
         where crm_settings.value->>$1::text is distinct from $2::text
       returning key`,
      [key, today],
    ),
  );
}

/** A run that failed gives the day back, so the next check tries again. */
async function releaseDay(key: string, today: string, cause: unknown): Promise<never> {
  await db
    .query(`update crm_settings set value = value - $1::text where key = '_scheduler' and value->>$1::text = $2::text`, [key, today])
    .catch((e) => console.error("[scheduler] couldn't release the day", e));
  throw cause;
}

/**
 * The morning top-up (Settings → Allocation): once a day, Monday–Saturday,
 * after the chosen time. The day is claimed atomically so two server
 * instances can never both run it.
 */
export async function maybeAutoTopUp(opts: { ignoreTime?: boolean } = {}) {
  const s = await getSetting("allocation");
  if (!s.autoEnabled) return null;
  const { timezone } = await getSetting("reports");
  if (new Intl.DateTimeFormat("en-GB", { timeZone: timezone, weekday: "short" }).format(new Date()) === "Sun") return null;
  if (!opts.ignoreTime && localHHMM(timezone) < s.autoTime) return null;
  const today = todayLocal(new Date(), timezone);
  if (!(await claimDay("lastAutoTopUp", today))) return null;
  console.log(`[scheduler] morning top-up for ${today}`);
  return autoTopUp();
}

/** Once a day: tell each salesperson how many of their prospects have gone stale. */
async function staleNudges() {
  const { staleDays } = await getSetting("allocation");
  const rows = await db.many<{ owner_id: string; n: number }>(
    `select c.owner_id, count(*)::int as n from crm_contacts c where ${STALE_SQL.replace("$STALE", "$1")} group by c.owner_id`,
    [staleDays],
  );
  for (const r of rows) {
    await notify(r.owner_id, "stale", `${r.n} prospect${r.n === 1 ? " has" : "s have"} gone quiet`, `No touch in ${staleDays}+ days and nothing scheduled. Give them a call or a next step.`, "/sales/prospects?filter=stale");
  }
  return rows.length;
}

async function retention() {
  const t = await getSetting("telephony");
  if (!t.retentionDays) return 0;
  const old = await db.many(
    `select id, recording_path from crm_calls where recording_path is not null and started_at < now() - make_interval(days => $1::int) limit 500`,
    [t.retentionDays],
  );
  let removed = 0;
  for (const c of old) {
    try {
      await storage.remove(c.recording_path);
    } catch (e) {
      // Keep the path: without it the file could never be found again to delete.
      console.error("[scheduler] couldn't delete an old recording; trying again tomorrow", e);
      continue;
    }
    await db.query(`update crm_calls set recording_path = null, recording_status = 'unavailable' where id = $1`, [c.id]);
    removed++;
  }
  return removed;
}

export async function runMaintenance() {
  const reminders = await sendDueReminders();
  const escalated = await escalateOverdue();
  const report = await maybeRunDailyReports();
  const topUp = await maybeAutoTopUp();
  const st = await state();
  let removed = 0;
  const today = todayLocal();
  if (st.lastRetention !== today) {
    removed = await retention();
    await pruneEvents();
    await staleNudges();
    await saveState({ lastRetention: today });
  }
  return { reminders, escalated, report, topUp, recordingsRemoved: removed };
}

let lastNudge = 0;

/**
 * Serverless stand-in for the minute-by-minute clock: called (throttled to
 * once a minute per instance, and once a minute across instances) whenever
 * someone uses the CRM. Sends due reminders, runs the end-of-day reports if
 * their time has passed, and works through any queued jobs.
 */
export async function opportunisticMaintenance() {
  if (Date.now() - lastNudge < 60_000) return;
  lastNudge = Date.now();
  const claimed = await db.maybe(
    `insert into crm_settings (key, value) values ('_nudge', '{}'::jsonb)
     on conflict (key) do update set updated_at = now() where crm_settings.updated_at < now() - interval '60 seconds'
     returning key`,
  );
  if (!claimed) return;
  await sendDueReminders();
  await maybeRunDailyReports();
  await maybeAutoTopUp();
  await drain({ budgetMs: 120_000, concurrency: 3 });
}

export function startScheduler() {
  if (!env.inProcessScheduler) return;
  cron.schedule("* * * * *", () => {
    sendDueReminders().catch((e) => console.error("[scheduler] reminders", e));
    maybeRunDailyReports().catch((e) => console.error("[scheduler] daily reports", e));
    maybeAutoTopUp().catch((e) => console.error("[scheduler] auto top-up", e));
  });
  cron.schedule("*/15 * * * *", () => {
    escalateOverdue().catch((e) => console.error("[scheduler] escalation", e));
  });
  cron.schedule("30 3 * * *", () => {
    retention().catch((e) => console.error("[scheduler] retention", e));
    pruneEvents().catch(() => {});
  }, { timezone: env.timezone });
  cron.schedule("15 9 * * 1-6", () => {
    staleNudges().catch((e) => console.error("[scheduler] stale", e));
  }, { timezone: env.timezone });
}
