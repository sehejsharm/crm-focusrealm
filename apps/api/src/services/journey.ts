import { db } from "../db/index.js";
import type { AuthUser } from "../lib/auth.js";
import { badRequest, forbidden, notFound } from "../lib/http.js";
import { activity, audit } from "../lib/record.js";
import { broadcast } from "../lib/bus.js";
import { canWork, closeContact, getContactRow, moveStage } from "./contacts.js";

/**
 * The deal journey: every lead sits on one step, from Prospect to Contract
 * signed. Built-in steps follow the CRM's own data (calls, qualification,
 * Legion meetings, closing); founder-added steps are set by hand and give way
 * to the built-in step again when the lead's milestone changes (DB trigger).
 */

export interface Step {
  id: string;
  system_key: string | null;
  label: string;
  description: string | null;
  color: string;
  position: number;
}

/** The built-in step a lead is on, from its stage, status and calls. */
const SYSTEM_KEY_SQL = `case
  when c.status = 'closed_won' then 'won'
  when c.status in ('closed_lost', 'disqualified') then 'lost'
  when c.stage = 'legion_meet_3' then 'meet_3'
  when c.stage = 'legion_meet_2' then 'meet_2'
  when c.stage = 'legion_meet_1' then 'meet_1'
  when c.stage = 'qualified' or c.status in ('qualification_review', 'qualified', 'handoff_pending', 'handed_off') then 'qualified'
  when c.call_count > 0 or c.status in ('outreach', 'follow_up', 'returned') then 'initial_call'
  else 'prospect'
end`;
const OPEN = `c.status not in ('closed_won', 'closed_lost', 'disqualified')`;
/** The step a lead is on: a hand-set step while the deal is open, else the built-in one. */
const STEP_ID_SQL = `coalesce(case when ${OPEN} then c.journey_step_id end, ss.id)`;
const JOURNEY_FROM = `crm_contacts c
  left join crm_companies co on co.id = c.company_id
  left join crm_pipeline_steps ss on ss.system_key = (${SYSTEM_KEY_SQL})`;

export async function listSteps() {
  return db.many<Step>(`select id, system_key, label, description, color, position from crm_pipeline_steps order by position`);
}

// ------------------------------------------------------------- the journey

export interface JourneyFilters {
  step?: string; // step id, or "lost"
  q?: string;
  ownerId?: string;
  mine?: boolean;
  sort?: "advanced" | "recent" | "waiting" | "name";
  page: number;
  pageSize: number;
}

export async function journey(user: AuthUser, f: JourneyFilters) {
  const scope: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    scope.push(sql.replaceAll("?", `$${params.length}`));
  };
  if (user.role === "sales_rep") add("c.owner_id = ?", user.id);
  else if (f.mine) add("(c.owner_id = ? or c.legion_owner_id = ?)", user.id);
  if (f.ownerId) add("(c.owner_id = ? or c.legion_owner_id = ?)", f.ownerId);
  const scoped = scope.length ? `where ${scope.join(" and ")}` : "";

  // Counts per step over everything in scope (the rail at the top).
  const counts = await db.many<{ step_id: string | null; lost: boolean; n: number }>(
    `select ${STEP_ID_SQL} as step_id, c.status in ('closed_lost', 'disqualified') as lost, count(*)::int as n
     from ${JOURNEY_FROM} ${scoped} group by 1, 2`,
    params,
  );

  // The list: search and step filters on top of the scope.
  const where = [...scope];
  const lp = [...params];
  const addL = (sql: string, v: unknown) => {
    lp.push(v);
    where.push(sql.replaceAll("?", `$${lp.length}`));
  };
  if (f.q?.trim()) {
    const q = f.q.trim().toLowerCase();
    addL(
      `(lower(c.full_name) like ? or lower(coalesce(co.name, '')) like ? or lower(coalesce(c.email, '')) like ?
        or lower(coalesce(c.city, '')) like ? or lower(coalesce(c.designation, '')) like ? or c.phone_key like ?)`,
      `%${q}%`,
    );
  }
  if (f.step === "lost") where.push(`c.status in ('closed_lost', 'disqualified')`);
  else {
    where.push(`c.status not in ('closed_lost', 'disqualified')`);
    if (f.step) addL(`${STEP_ID_SQL} = ?::uuid`, f.step);
  }
  const w = `where ${where.join(" and ")}`;
  const since = `coalesce(case when ${OPEN} then c.journey_step_at end,
      (select max(a.created_at) from crm_activities a where a.contact_id = c.id and a.kind in ('stage', 'closed')), c.created_at)`;
  const order = {
    advanced: "st.position desc nulls last, c.updated_at desc",
    recent: "coalesce(c.last_contacted_at, c.updated_at) desc",
    waiting: "since asc",
    name: "c.full_name asc",
  }[f.sort ?? "advanced"];

  const total = (await db.one<{ n: number }>(`select count(*)::int as n from ${JOURNEY_FROM} ${w}`, lp)).n;
  lp.push(f.pageSize, (f.page - 1) * f.pageSize);
  const rows = await db.many(
    `select c.id, c.full_name, c.designation, c.city, c.status, c.stage, c.temperature, c.phone_key, c.do_not_contact,
       c.owner_id, c.legion_owner_id, c.last_contacted_at, c.call_count, c.last_call_outcome,
       co.name as company_name, o.full_name as owner_name, o.avatar_hue as owner_hue, lo.full_name as legion_name, lo.avatar_hue as legion_hue,
       ${STEP_ID_SQL} as step_id, ${since} as since,
       (select min(k.started_at) from crm_calls k where k.contact_id = c.id) as first_call_at,
       coalesce((select min(h.created_at) from crm_handoffs h where h.contact_id = c.id),
                (select min(a.created_at) from crm_activities a where a.contact_id = c.id and a.kind = 'stage' and a.meta->>'to' = 'qualified')) as qualified_at,
       (select coalesce(json_agg(json_build_object('stage', m.stage, 'at', m.scheduled_at, 'status', m.status) order by m.scheduled_at), '[]'::json)
          from crm_meetings m where m.contact_id = c.id and m.status <> 'cancelled') as meetings,
       (select jsonb_object_agg(x.k, x.t) from (select a.meta->>'stepId' as k, max(a.created_at) as t from crm_activities a
          where a.contact_id = c.id and a.kind = 'journey' group by 1) x) as step_dates,
       case when c.status = 'closed_won' then coalesce((select max(a.created_at) from crm_activities a where a.contact_id = c.id and a.kind = 'closed'), c.updated_at) end as won_at,
       (select min(t.due_at) from crm_tasks t where t.contact_id = c.id and t.status = 'open') as next_task_at
     from ${JOURNEY_FROM}
       left join crm_pipeline_steps st on st.id = ${STEP_ID_SQL}
       left join crm_users o on o.id = c.owner_id
       left join crm_users lo on lo.id = c.legion_owner_id
     ${w}
     order by ${order}
     limit $${lp.length - 1} offset $${lp.length}`,
    lp,
  );

  const byStep: Record<string, number> = {};
  let lost = 0;
  for (const r of counts) {
    if (r.lost) lost += r.n;
    else if (r.step_id) byStep[r.step_id] = (byStep[r.step_id] ?? 0) + r.n;
  }
  return { steps: await listSteps(), counts: byStep, lost, total, page: f.page, pageSize: f.pageSize, rows };
}

// ------------------------------------------------------ moving a lead along

const SYSTEM_STAGE: Record<string, "prospect" | "qualified" | "legion_meet_1" | "legion_meet_2" | "legion_meet_3"> = {
  prospect: "prospect",
  initial_call: "prospect",
  qualified: "qualified",
  meet_1: "legion_meet_1",
  meet_2: "legion_meet_2",
  meet_3: "legion_meet_3",
};

/** Put a lead on any step: built-in steps use the CRM's own rules, added steps are set directly. */
export async function moveToStep(user: AuthUser, contactId: string, stepId: string, note?: string | null) {
  const c = await getContactRow(contactId);
  if (stepId === "lost") {
    await closeContact(user, contactId, "lost", note);
    return;
  }
  const step = await db.maybe<Step>(`select * from crm_pipeline_steps where id = $1`, [stepId]);
  if (!step) throw notFound("That step no longer exists");

  if (!step.system_key) {
    if (!canWork(user, c)) throw forbidden("You can only move your own leads");
    if (["closed_won", "closed_lost", "disqualified"].includes(c.status)) {
      throw badRequest("This deal is closed. Reopen it by moving it to a meeting step first.");
    }
    await db.query(`update crm_contacts set journey_step_id = $2, journey_step_at = now(), updated_at = now() where id = $1`, [contactId, step.id]);
    await activity(contactId, user.id, "journey", `Moved to ${step.label}`, note ?? null, { stepId: step.id });
    broadcast({ type: "contact.updated", data: { id: contactId } });
    return;
  }

  if (step.system_key === "won") {
    await closeContact(user, contactId, "won", note);
    return;
  }
  const stage = SYSTEM_STAGE[step.system_key];
  if (!stage) throw badRequest("Unknown step");
  // A hand-set step gives way to the built-in one chosen here.
  await db.query(`update crm_contacts set journey_step_id = null, journey_step_at = null where id = $1`, [contactId]);
  if (c.stage !== stage || ["closed_won", "closed_lost", "disqualified"].includes(c.status)) {
    await moveStage(user, contactId, stage, note);
  }
  broadcast({ type: "contact.updated", data: { id: contactId } });
}

// ----------------------------------------------------- customising steps

const COLOR = /^#[0-9a-f]{6}$/i;

async function stepOr404(id: string) {
  const s = await db.maybe<Step>(`select * from crm_pipeline_steps where id = $1`, [id]);
  if (!s) throw notFound("Step not found");
  return s;
}

export async function addStep(user: AuthUser, input: { label: string; description?: string | null; color?: string | null; afterId: string }) {
  const after = await stepOr404(input.afterId);
  if (after.system_key === "won") throw badRequest("Add steps before Contract signed: it's always the last step");
  let next = await db.maybe<{ position: number }>(`select position from crm_pipeline_steps where position > $1 order by position limit 1`, [after.position]);
  let a = after.position;
  if (next && next.position - a < 2) {
    // No room left between the two: spread every step out and try again.
    await db.query(`update crm_pipeline_steps set position = position * 10`);
    a *= 10;
    next = { position: next.position * 10 };
  }
  const position = next ? Math.floor((a + next.position) / 2) : a + 100;
  const color = input.color && COLOR.test(input.color) ? input.color : "#0d9488";
  const s = await db.one<Step>(
    `insert into crm_pipeline_steps (label, description, color, position, created_by) values ($1, $2, $3, $4, $5) returning *`,
    [input.label.trim(), input.description?.trim() || null, color, position, user.id],
  );
  await audit({ id: user.id, label: user.full_name }, "pipeline.step_added", "pipeline_step", s.id, { label: s.label, after: after.label });
  return s;
}

export async function updateStep(user: AuthUser, id: string, patch: { label?: string; description?: string | null; color?: string }) {
  const s = await stepOr404(id);
  const label = patch.label?.trim() || s.label;
  const description = patch.description === undefined ? s.description : patch.description?.trim() || null;
  const color = patch.color && COLOR.test(patch.color) ? patch.color : s.color;
  const r = await db.one<Step>(
    `update crm_pipeline_steps set label = $2, description = $3, color = $4, updated_at = now() where id = $1 returning *`,
    [id, label, description, color],
  );
  await audit({ id: user.id, label: user.full_name }, "pipeline.step_updated", "pipeline_step", id, { from: s.label, to: label });
  return r;
}

/** Move an added step one place earlier or later. Built-in steps keep their order. */
export async function shiftStep(user: AuthUser, id: string, dir: "up" | "down") {
  const s = await stepOr404(id);
  if (s.system_key) throw badRequest("Built-in steps stay in order; you can rename them");
  const n = await db.maybe<Step>(
    dir === "up"
      ? `select * from crm_pipeline_steps where position < $1 order by position desc limit 1`
      : `select * from crm_pipeline_steps where position > $1 order by position limit 1`,
    [s.position],
  );
  if (!n || n.system_key === "prospect" || n.system_key === "won") {
    throw badRequest(dir === "up" ? "Prospect is always the first step" : "Contract signed is always the last step");
  }
  await db.tx(async (q) => {
    await q.query(`update crm_pipeline_steps set position = $2 where id = $1`, [s.id, n.position]);
    await q.query(`update crm_pipeline_steps set position = $2 where id = $1`, [n.id, s.position]);
  });
  await audit({ id: user.id, label: user.full_name }, "pipeline.step_moved", "pipeline_step", id, { label: s.label, dir });
}

export async function deleteStep(user: AuthUser, id: string) {
  const s = await stepOr404(id);
  if (s.system_key) throw badRequest("Built-in steps can't be removed; rename them instead");
  const n = (await db.one<{ n: number }>(`select count(*)::int as n from crm_contacts where journey_step_id = $1`, [id])).n;
  await db.query(`delete from crm_pipeline_steps where id = $1`, [id]);
  await audit({ id: user.id, label: user.full_name }, "pipeline.step_removed", "pipeline_step", id, { label: s.label, leads: n });
  return { movedBack: n };
}
