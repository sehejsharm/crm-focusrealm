import { db } from "../db/index.js";
import { env } from "../env.js";
import type { AuthUser } from "../lib/auth.js";
import { badRequest } from "../lib/http.js";
import { audit } from "../lib/record.js";

/**
 * GTM outreach metrics. Calls come from call records (made with the Call
 * button or logged by hand); emails, LinkedIn and WhatsApp messages are
 * logged as daily counts per person. WhatsApp messages opened from the CRM
 * are counted on top of the logged number.
 */

export const CHANNELS = ["email", "linkedin", "whatsapp"] as const;
export type Channel = (typeof CHANNELS)[number];

// Placed into SQL text, so only a plain IANA zone name is accepted.
const TZ = /^[A-Za-z_/+-]+$/.test(env.timezone) ? env.timezone : "Asia/Kolkata";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function checkDay(day: string) {
  if (!DAY.test(day)) throw badRequest("That date isn't right");
  const t = today();
  if (day > t) throw badRequest("You can't log a day in the future");
  const oldest = new Date(Date.now() - 31 * 86_400_000).toISOString().slice(0, 10);
  if (day < oldest) throw badRequest("Log days from the last 30 days");
}

/** One person's numbers for one day (what the log form shows). */
export async function myDay(user: AuthUser, day = today()) {
  checkDay(day);
  const rows = await db.many<{ channel: Channel; count: number; note: string | null }>(
    `select channel, count, note from crm_outreach_logs where user_id = $1 and day = $2::date`,
    [user.id, day],
  );
  const auto = await db.one<{ calls: number; whatsapp: number }>(
    `select
       (select count(*)::int from crm_calls k where k.user_id = $1 and k.status <> 'cancelled'
          and (k.started_at at time zone '${TZ}')::date = $2::date) as calls,
       (select count(*)::int from crm_activities a where a.user_id = $1 and a.kind = 'whatsapp'
          and (a.created_at at time zone '${TZ}')::date = $2::date) as whatsapp`,
    [user.id, day],
  );
  const by = Object.fromEntries(rows.map((r) => [r.channel, r.count])) as Partial<Record<Channel, number>>;
  return {
    day,
    email: by.email ?? 0,
    linkedin: by.linkedin ?? 0,
    whatsapp: by.whatsapp ?? 0,
    note: rows.find((r) => r.note)?.note ?? null,
    calls: auto.calls,
    whatsappFromCrm: auto.whatsapp,
  };
}

/** Set a day's numbers. Logging the same day again replaces them. */
export async function logDay(user: AuthUser, input: { day?: string | null; email?: number; linkedin?: number; whatsapp?: number; note?: string | null }) {
  const day = input.day || today();
  checkDay(day);
  const values: [Channel, number | undefined][] = [["email", input.email], ["linkedin", input.linkedin], ["whatsapp", input.whatsapp]];
  if (values.every(([, v]) => v === undefined)) throw badRequest("Enter at least one number");
  for (const [channel, count] of values) {
    if (count === undefined) continue;
    await db.query(
      `insert into crm_outreach_logs (user_id, day, channel, count, note) values ($1, $2::date, $3, $4, $5)
       on conflict (user_id, day, channel) do update set count = excluded.count, note = excluded.note, updated_at = now()`,
      [user.id, day, channel, count, input.note?.trim() || null],
    );
  }
  await audit({ id: user.id, label: user.full_name }, "outreach.logged", "user", user.id, { day, email: input.email, linkedin: input.linkedin, whatsapp: input.whatsapp });
  return myDay(user, day);
}

/**
 * Everyone's numbers over a range: per person and per day. Salespeople see
 * only their own; sales heads, Legion and founders see the whole team.
 */
export async function summary(user: AuthUser, f: { from: string; to: string }) {
  if (!DAY.test(f.from) || !DAY.test(f.to) || f.from > f.to) throw badRequest("Pick a valid date range");
  const params: unknown[] = [f.from, f.to];
  let mine = "";
  if (user.role === "sales_rep") {
    params.push(user.id);
    mine = `and x.user_id = $${params.length}`;
  }
  // One stream of (person, day, channel, count) from the three sources.
  const facts = `
    select user_id, day, channel, count from crm_outreach_logs where day between $1::date and $2::date
    union all
    select k.user_id, (k.started_at at time zone '${TZ}')::date, 'call', 1 from crm_calls k
      where k.status <> 'cancelled' and (k.started_at at time zone '${TZ}')::date between $1::date and $2::date
    union all
    select a.user_id, (a.created_at at time zone '${TZ}')::date, 'whatsapp', 1 from crm_activities a
      where a.kind = 'whatsapp' and a.user_id is not null and (a.created_at at time zone '${TZ}')::date between $1::date and $2::date`;
  const people = await db.many(
    `select u.id, u.full_name, u.avatar_hue, u.role,
       coalesce(sum(x.count) filter (where x.channel = 'call'), 0)::int as calls,
       coalesce(sum(x.count) filter (where x.channel = 'email'), 0)::int as email,
       coalesce(sum(x.count) filter (where x.channel = 'linkedin'), 0)::int as linkedin,
       coalesce(sum(x.count) filter (where x.channel = 'whatsapp'), 0)::int as whatsapp,
       count(distinct x.day)::int as active_days
     from (${facts}) x join crm_users u on u.id = x.user_id
     where true ${mine}
     group by u.id order by (sum(x.count)) desc`,
    params,
  );
  const days = await db.many(
    `select to_char(x.day, 'YYYY-MM-DD') as day,
       coalesce(sum(x.count) filter (where x.channel = 'call'), 0)::int as calls,
       coalesce(sum(x.count) filter (where x.channel = 'email'), 0)::int as email,
       coalesce(sum(x.count) filter (where x.channel = 'linkedin'), 0)::int as linkedin,
       coalesce(sum(x.count) filter (where x.channel = 'whatsapp'), 0)::int as whatsapp
     from (${facts}) x where true ${mine} group by x.day order by x.day`,
    params,
  );
  const totals = people.reduce(
    (t, p) => ({ calls: t.calls + p.calls, email: t.email + p.email, linkedin: t.linkedin + p.linkedin, whatsapp: t.whatsapp + p.whatsapp }),
    { calls: 0, email: 0, linkedin: 0, whatsapp: 0 },
  );
  return { from: f.from, to: f.to, totals, people, days };
}
