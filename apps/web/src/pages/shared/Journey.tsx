import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { CalendarClock, ChevronRight, KanbanSquare, Plus, Route, Search, Settings2, Trophy, Users, XCircle } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CallButton } from "../../components/call";
import { type JourneyStep, MoveToStep, StepsEditor } from "../../components/journey";
import { Counter } from "../../components/motion";
import { Avatar, Button, Card, Empty, Input, PageHeader, Select, Skeleton, Tabs } from "../../components/ui";
import { api, qs } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { ago, cn, fmtDate, fmtDateTime } from "../../lib/format";
import { BoardView } from "./Pipeline";
import { AddProspect, Temperature } from "./Prospects";

interface Lead {
  id: string;
  full_name: string;
  designation: string | null;
  city: string | null;
  status: string;
  stage: string;
  temperature: number | null;
  phone_key: string | null;
  do_not_contact: boolean;
  owner_id: string | null;
  legion_owner_id: string | null;
  company_name: string | null;
  owner_name: string | null;
  owner_hue: number | null;
  legion_name: string | null;
  legion_hue: number | null;
  step_id: string | null;
  since: string;
  call_count: number;
  last_contacted_at: string | null;
  first_call_at: string | null;
  qualified_at: string | null;
  meetings: { stage: string; at: string; status: string }[];
  step_dates: Record<string, string> | null;
  won_at: string | null;
  next_task_at: string | null;
}
interface JourneyData {
  steps: JourneyStep[];
  counts: Record<string, number>;
  lost: number;
  total: number;
  page: number;
  pageSize: number;
  rows: Lead[];
}

const VIEW_KEY = "fr.pipeline.view";
const MEET_STAGE: Record<string, string> = { meet_1: "legion_meet_1", meet_2: "legion_meet_2", meet_3: "legion_meet_3" };

/**
 * The pipeline as a journey: where every lead is, from Prospect to Contract
 * signed. A rail of steps with counts and conversion on top (tap one to
 * filter), then each lead with its own progress track and the dates it
 * reached each step. The old board is one tap away.
 */
export default function Journey() {
  const [view, setView] = useState<"journey" | "board">(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "board" ? "board" : "journey";
    } catch {
      return "journey";
    }
  });
  const pick = (v: "journey" | "board") => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private mode */
    }
  };
  const switcher = (
    <Tabs value={view} onChange={pick} items={[{ value: "journey", label: <span className="flex items-center gap-1.5"><Route className="size-3.5" />Journey</span> }, { value: "board", label: <span className="flex items-center gap-1.5"><KanbanSquare className="size-3.5" />Board</span> }]} />
  );
  return view === "board" ? <BoardView switcher={switcher} /> : <JourneyView switcher={switcher} />;
}

function JourneyView({ switcher }: { switcher: ReactNode }) {
  const { user } = useAuth();
  const nav = useNavigate();
  const founder = user?.role === "founder";
  const rep = user?.role === "sales_rep";
  const [scope, setScope] = useState<"all" | "mine">(rep ? "mine" : "all");
  const [step, setStep] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [owner, setOwner] = useState("");
  const [sort, setSort] = useState<"advanced" | "recent" | "waiting" | "name">("advanced");
  const [pages, setPages] = useState(1);
  const [moving, setMoving] = useState<Lead | null>(null);
  const [editing, setEditing] = useState<{ after?: string | null } | null>(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDq(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => setPages(1), [step, dq, owner, sort, scope]);

  const params = { step: step ?? undefined, q: dq || undefined, ownerId: owner || undefined, mine: !rep && scope === "mine" ? "1" : undefined, sort, pageSize: 40 * pages };
  const data = useQuery({ queryKey: ["journey", params], queryFn: () => api.get<JourneyData>(`/pipeline/journey${qs(params)}`), placeholderData: keepPreviousData });
  const people = useQuery({ queryKey: ["users"], queryFn: () => api.get<{ users: any[] }>("/users"), enabled: !rep });
  const d = data.data;
  const steps = d?.steps ?? [];
  const indexOf = useMemo(() => new Map(steps.map((s, i) => [s.id, i])), [steps]);

  // How many leads reached each step or beyond (for conversion between steps).
  const reached = useMemo(() => {
    const out: number[] = [];
    let acc = 0;
    for (let i = steps.length - 1; i >= 0; i--) {
      acc += d?.counts[steps[i].id] ?? 0;
      out[i] = acc;
    }
    return out;
  }, [steps, d?.counts]);
  const won = steps.find((s) => s.system_key === "won");
  const wonCount = won ? d?.counts[won.id] ?? 0 : 0;
  const open = Object.values(d?.counts ?? {}).reduce((a, b) => a + b, 0) - wonCount;
  const meetIdx = steps.findIndex((s) => s.system_key === "meet_1");
  const inMeetings = meetIdx >= 0 ? steps.slice(meetIdx, -1).reduce((a, s) => a + (d?.counts[s.id] ?? 0), 0) : 0;
  const winRate = wonCount + (d?.lost ?? 0) ? Math.round((wonCount / (wonCount + (d?.lost ?? 0))) * 100) : null;
  const maxCount = Math.max(1, ...steps.map((s) => d?.counts[s.id] ?? 0));
  const activeStep = steps.find((s) => s.id === step);

  return (
    <div>
      <PageHeader
        eyebrow="Pipeline"
        title="Deal journey"
        subtitle="Where every lead is, from first call to signed contract. Tap a step to see who's on it."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {switcher}
            {!rep && <Tabs value={scope} onChange={setScope} items={[{ value: "all", label: "Whole team" }, { value: "mine", label: "Mine" }]} />}
            {founder && <Button variant="secondary" icon={<Settings2 className="size-4" />} onClick={() => setEditing({})}>Edit steps</Button>}
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add prospect</Button>
          </div>
        }
      />

      {/* Headline numbers */}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Open deals" value={open} tone="brand" />
        <Stat label="In meetings & proposals" value={inMeetings} tone="violet" />
        <Stat label={won?.label ?? "Contract signed"} value={wonCount} tone="emerald" icon={<Trophy className="size-4" />} />
        <Stat label="Win rate (won vs lost)" value={winRate} suffix="%" tone="slate" />
      </div>

      {/* The rail of steps */}
      <Card className="mb-5 overflow-hidden p-0" spotlight={false}>
        <div className="flex items-center justify-between gap-3 px-5 pt-4">
          <p className="text-[13px] font-semibold text-fg">The journey</p>
          {step && <button onClick={() => setStep(null)} className="text-xs font-semibold text-accent hover:underline">Show everyone</button>}
        </div>
        <div className="scroll-x-fade overflow-x-auto px-5 pt-3 pb-5">
          <div className="flex min-w-max items-stretch">
            {data.isLoading && !d
              ? Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="mr-3 h-32 w-40" />)
              : steps.map((s, i) => (
                  <div key={s.id} className="flex items-stretch">
                    {i > 0 && (
                      <Connector
                        rate={reached[i - 1] ? Math.round((reached[i] / reached[i - 1]) * 100) : null}
                        onAdd={founder && s.system_key !== "prospect" ? () => setEditing({ after: steps[i - 1].id }) : undefined}
                        from={steps[i - 1].color}
                        to={s.color}
                      />
                    )}
                    <StepCard step={s} count={d?.counts[s.id] ?? 0} max={maxCount} active={step === s.id} dim={!!step && step !== s.id} onClick={() => setStep(step === s.id ? null : s.id)} index={i} />
                  </div>
                ))}
            {d && (
              <>
                <div className="w-6" />
                <motion.button
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  onClick={() => setStep(step === "lost" ? null : "lost")}
                  className={cn("flex w-32 flex-col justify-between rounded-2xl border border-dashed p-3.5 text-left transition", step === "lost" ? "border-danger bg-danger-soft" : "border-line-strong hover:bg-surface-hover", step && step !== "lost" && "opacity-50")}
                >
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-muted"><XCircle className="size-3.5" /> Lost</span>
                  <span className="text-2xl font-bold text-fg tabular-nums"><Counter value={d.lost} /></span>
                  <span className="text-[11px] text-subtle">Not going ahead</span>
                </motion.button>
              </>
            )}
          </div>
        </div>
      </Card>

      {/* Find and filter */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-64">
          <Input icon={<Search className="size-4" />} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a lead by name, company, phone, city…" />
        </div>
        {!rep && (
          <Select value={owner} onChange={(e) => setOwner(e.target.value)} className="w-auto min-w-40">
            <option value="">Anyone's leads</option>
            {(people.data?.users ?? []).filter((u) => u.status === "active" && u.role !== "founder").map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
          </Select>
        )}
        <Select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="w-auto min-w-40">
          <option value="advanced">Furthest along first</option>
          <option value="recent">Recently in touch</option>
          <option value="waiting">Waiting longest</option>
          <option value="name">Name A–Z</option>
        </Select>
      </div>
      <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-muted">
        <b className="text-fg tabular-nums">{(d?.total ?? 0).toLocaleString("en-IN")}</b> {step === "lost" ? "lost leads" : "leads"}
        {activeStep && (
          <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold text-white" style={{ background: activeStep.color }}>
            {activeStep.label}
            <button aria-label="Clear step filter" onClick={() => setStep(null)} className="opacity-80 hover:opacity-100">×</button>
          </span>
        )}
        {dq && <span>matching “{dq}”</span>}
        <span className="hidden text-xs text-subtle md:inline">· Tap Move on any lead to put it on another step</span>
      </p>

      {/* The leads */}
      {data.isLoading && !d ? (
        <div className="space-y-2">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-24" />)}</div>
      ) : !d?.rows.length ? (
        <Card><Empty icon={<Users className="size-6" />} title={dq ? `Nobody matches “${dq}”` : "No leads on this step"} body={dq ? "Try part of the name, the company or the phone number." : "When a lead reaches it, they show up here."} /></Card>
      ) : (
        <div className="space-y-2">
          <AnimatePresence initial={false}>
            {d.rows.map((l, i) => (
              <LeadRow key={l.id} lead={l} steps={steps} index={indexOf.get(l.step_id ?? "") ?? -1} delay={Math.min(i, 12) * 0.025} onOpen={() => nav(`/${user?.portal}/contacts/${l.id}`)} onMove={() => setMoving(l)} />
            ))}
          </AnimatePresence>
          {d.rows.length < d.total && (
            <div className="pt-2 text-center">
              <Button variant="secondary" loading={data.isFetching} onClick={() => setPages((p) => p + 1)}>Show more ({(d.total - d.rows.length).toLocaleString("en-IN")} left)</Button>
            </div>
          )}
        </div>
      )}

      <MoveToStep open={!!moving} onClose={() => setMoving(null)} contact={moving} currentStepId={moving?.step_id} />
      {founder && <StepsEditor open={!!editing} onClose={() => setEditing(null)} addAfter={editing?.after} />}
      <AddProspect open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}

function Stat({ label, value, suffix, tone, icon }: { label: string; value: number | null; suffix?: string; tone: "brand" | "violet" | "emerald" | "slate"; icon?: ReactNode }) {
  const bar = { brand: "from-brand-400 to-brand-600", violet: "from-indigo-400 to-violet-600", emerald: "from-emerald-400 to-emerald-600", slate: "from-slate-300 to-slate-500" }[tone];
  return (
    <Card className="relative overflow-hidden p-4" spotlight={false}>
      <span className={cn("absolute inset-x-0 top-0 h-1 bg-gradient-to-r", bar)} />
      <p className="flex items-center gap-1.5 text-xs font-semibold text-muted">{icon}{label}</p>
      <p className="mt-1 text-2xl font-bold text-fg tabular-nums md:text-3xl">{value == null ? "—" : <Counter value={value} suffix={suffix} />}</p>
    </Card>
  );
}

function StepCard({ step, count, max, active, dim, onClick, index }: { step: JourneyStep; count: number; max: number; active: boolean; dim: boolean; onClick: () => void; index: number }) {
  return (
    <motion.button
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: dim ? 0.5 : 1, y: 0 }}
      transition={{ delay: index * 0.04, ease: [0.16, 1, 0.3, 1], duration: 0.5 }}
      whileHover={{ y: -3 }}
      onClick={onClick}
      title={step.description ?? undefined}
      className={cn("relative flex w-[136px] flex-col overflow-hidden rounded-2xl border bg-surface p-3.5 text-left transition-shadow md:w-[146px]", active ? "shadow-lg" : "border-line hover:shadow-md")}
      style={active ? { borderColor: step.color, boxShadow: `0 10px 30px -12px ${step.color}` } : undefined}
    >
      <span className="absolute inset-x-0 top-0 h-1" style={{ background: step.color }} />
      <span className="flex items-center gap-1.5 text-xs font-semibold text-muted">
        <span className="size-2 rounded-full" style={{ background: step.color }} />
        <span className="truncate">{step.label}</span>
      </span>
      <span className="mt-1.5 text-[28px] leading-none font-bold text-fg tabular-nums"><Counter value={count} /></span>
      <span className="mt-3 h-1.5 overflow-hidden rounded-full bg-sunken">
        <motion.span className="block h-full rounded-full" style={{ background: step.color }} initial={{ width: 0 }} animate={{ width: `${Math.max(count ? 4 : 0, (count / max) * 100)}%` }} transition={{ duration: 0.9, delay: 0.2 + index * 0.04 }} />
      </span>
      {!step.system_key && <span className="mt-2 text-[10.5px] font-semibold text-subtle">Your step</span>}
      {active && <motion.span layoutId="step-active" className="absolute inset-0 rounded-2xl ring-2" style={{ ["--tw-ring-color" as string]: step.color }} />}
    </motion.button>
  );
}

function Connector({ rate, onAdd, from, to }: { rate: number | null; onAdd?: () => void; from: string; to: string }) {
  return (
    <div className="group relative flex w-12 shrink-0 flex-col items-center justify-center md:w-12">
      <span className="absolute top-1/2 right-1 left-1 h-0.5 -translate-y-1/2 rounded-full opacity-60" style={{ background: `linear-gradient(90deg, ${from}, ${to})` }} />
      <motion.span className="absolute top-1/2 left-1 size-1.5 -translate-y-1/2 rounded-full" style={{ background: to }} animate={{ left: ["8%", "88%"], opacity: [0, 1, 0] }} transition={{ repeat: Infinity, duration: 2.2, ease: "easeInOut" }} />
      {rate != null && <span className="relative -mt-9 rounded-full bg-surface px-1.5 text-[10.5px] font-semibold text-muted tabular-nums">{rate}%</span>}
      {onAdd && (
        <button
          onClick={onAdd}
          aria-label="Add a step here"
          title="Add a step here"
          className="relative mt-9 grid size-6 place-items-center rounded-full border border-dashed border-brand-400 bg-surface text-accent opacity-60 transition hover:scale-110 hover:opacity-100 pointer-coarse:opacity-100 md:opacity-0 md:group-hover:opacity-100"
        >
          <Plus className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/** When the lead reached each step, as far as the CRM knows. */
function stepDate(l: Lead, s: JourneyStep): { at: string | null; note?: string } {
  if (!s.system_key) return { at: l.step_dates?.[s.id] ?? null };
  if (s.system_key === "initial_call") return { at: l.first_call_at, note: "First call" };
  if (s.system_key === "qualified") return { at: l.qualified_at, note: "Qualified" };
  if (s.system_key === "won") return { at: l.won_at, note: "Signed" };
  const stage = MEET_STAGE[s.system_key];
  if (stage) {
    const m = [...l.meetings].reverse().find((x) => x.stage === stage);
    return m ? { at: m.at, note: m.status === "completed" ? "Done" : m.status === "scheduled" ? "Booked" : m.status.replace("_", " ") } : { at: null };
  }
  return { at: null };
}

function LeadRow({ lead: l, steps, index, delay, onOpen, onMove }: { lead: Lead; steps: JourneyStep[]; index: number; delay: number; onOpen: () => void; onMove: () => void }) {
  const lost = ["closed_lost", "disqualified"].includes(l.status);
  const current = index >= 0 ? steps[index] : null;
  const color = lost ? "#94a3b8" : current?.color ?? "#94a3b8";
  const upcoming = l.meetings.find((m) => m.status === "scheduled" && new Date(m.at) > new Date());
  const days = Math.max(0, Math.floor((Date.now() - new Date(l.since).getTime()) / 86_400_000));
  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ delay, duration: 0.35 }}
      onClick={onOpen}
      className="group relative cursor-pointer overflow-hidden rounded-2xl border border-line bg-surface p-3.5 shadow-xs transition hover:border-line-strong hover:shadow-md md:p-4"
    >
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: color }} />
      <div className="grid items-center gap-x-5 gap-y-3 md:grid-cols-[minmax(180px,1.1fr)_minmax(260px,2fr)_minmax(150px,0.9fr)_auto]">
        {/* Who */}
        <div className="flex min-w-0 items-center gap-3 pl-1.5">
          <Avatar name={l.full_name} size={40} hue={210} />
          <div className="min-w-0">
            <p className="truncate font-semibold text-fg group-hover:text-accent">{l.full_name}</p>
            <p className="truncate text-xs text-muted">{[l.designation, l.company_name, l.city].filter(Boolean).join(" · ") || "—"}</p>
          </div>
        </div>

        {/* Where in the journey */}
        <div className="min-w-0">
          <div className="flex items-center">
            {steps.map((s, i) => {
              const passed = !lost && i <= index;
              const isNow = !lost && i === index;
              const dt = stepDate(l, s);
              return (
                <div key={s.id} className={cn("flex items-center", i < steps.length - 1 && "flex-1")}>
                  <span className="relative grid place-items-center" title={`${s.label}${dt.at ? ` · ${dt.note ? `${dt.note} ` : ""}${fmtDate(dt.at)}` : ""}`}>
                    {isNow && <motion.span className="absolute size-5 rounded-full" style={{ background: s.color }} animate={{ scale: [1, 1.9], opacity: [0.45, 0] }} transition={{ repeat: Infinity, duration: 1.8 }} />}
                    <span
                      className={cn("relative rounded-full transition-all", isNow ? "size-3.5 ring-[3px] ring-surface" : "size-2.5")}
                      style={{ background: passed ? s.color : "var(--color-line-strong, #d5dbe5)" }}
                    />
                  </span>
                  {i < steps.length - 1 && <span className="mx-0.5 h-[3px] flex-1 rounded-full" style={{ background: !lost && i < index ? `linear-gradient(90deg, ${s.color}, ${steps[i + 1].color})` : "var(--color-line, #e5e9f0)" }} />}
                </div>
              );
            })}
          </div>
          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
            <span className="font-bold" style={{ color: lost ? undefined : color }}>{lost ? "Lost" : current?.label ?? "—"}</span>
            <span className="text-muted">{days === 0 ? "since today" : `for ${days} day${days === 1 ? "" : "s"}`}</span>
            <Milestones lead={l} steps={steps} upTo={index} />
          </p>
        </div>

        {/* Who's on it, what's next */}
        <div className="flex min-w-0 items-center gap-3 md:block md:space-y-1.5">
          <div className="flex items-center gap-1.5">
            {l.owner_name ? <Avatar name={l.owner_name} hue={l.owner_hue ?? undefined} size={22} /> : <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[10.5px] font-semibold text-warning">Unassigned</span>}
            {l.legion_name && <Avatar name={l.legion_name} hue={l.legion_hue ?? undefined} size={22} className="-ml-2.5 ring-2 ring-surface" />}
            <span className="truncate text-xs text-muted">{[l.owner_name?.split(" ")[0], l.legion_name?.split(" ")[0]].filter(Boolean).join(" + ")}</span>
            <span className="ml-1"><Temperature value={l.temperature} /></span>
          </div>
          <p className="flex items-center gap-1.5 truncate text-xs">
            <CalendarClock className="size-3.5 shrink-0 text-subtle" />
            {upcoming ? (
              <span className="font-semibold text-fg">{label(upcoming.stage)} · {fmtDateTime(upcoming.at)}</span>
            ) : l.next_task_at ? (
              <span className={cn(new Date(l.next_task_at) < new Date() ? "font-semibold text-danger" : "text-fg")}>Follow-up {fmtDateTime(l.next_task_at)}</span>
            ) : l.last_contacted_at ? (
              <span className="text-muted">Last touch {ago(l.last_contacted_at)}</span>
            ) : (
              <span className="text-subtle">Not contacted yet</span>
            )}
          </p>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="soft" icon={<Route className="size-3.5" />} onClick={onMove}>Move</Button>
          {!l.do_not_contact && l.phone_key && <CallButton size="sm" label="" contact={{ id: l.id, full_name: l.full_name, company_name: l.company_name, phone_key: l.phone_key }} />}
          <ChevronRight className="hidden size-4 text-subtle md:block" />
        </div>
      </div>
    </motion.div>
  );
}

function label(stage: string) {
  return { legion_meet_1: "Meeting 1", legion_meet_2: "Meeting 2", legion_meet_3: "Meeting 3" }[stage] ?? stage;
}

/** The dates already reached, newest last: "1st call 9 Nov · Qualified 20 Nov · Meeting 1 18 Nov ✓". */
function Milestones({ lead, steps, upTo }: { lead: Lead; steps: JourneyStep[]; upTo: number }) {
  const items = steps
    .slice(0, Math.max(0, upTo + 1))
    .map((s) => ({ s, ...stepDate(lead, s) }))
    .filter((x) => x.at)
    .slice(-3);
  if (!items.length) return null;
  return (
    <span className="hidden min-w-0 truncate text-subtle sm:inline">
      · {items.map((x) => `${x.s.label} ${fmtDate(x.at)}${x.note === "Done" ? " ✓" : ""}`).join(" · ")}
    </span>
  );
}
