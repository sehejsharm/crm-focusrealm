import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import { KanbanSquare, Plus, Route, Search, SlidersHorizontal, Users } from "lucide-react";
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
import { AddProspect } from "./Prospects";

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
const MEET_LABEL: Record<string, string> = { legion_meet_1: "Meeting 1", legion_meet_2: "Meeting 2", legion_meet_3: "Meeting 3" };

/**
 * The pipeline as a journey: where every lead is, from Prospect to Contract
 * signed. A quiet row of stages with counts and conversion (tap one to
 * filter), then each lead with its stage, progress, people and next step.
 * The board is one tap away.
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
  const [editing, setEditing] = useState(false);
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

  // How many leads reached each step or beyond (conversion between steps).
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
  const lost = d?.lost ?? 0;
  const winRate = wonCount + lost ? Math.round((wonCount / (wonCount + lost)) * 100) : null;
  const activeStep = steps.find((s) => s.id === step);

  return (
    <div>
      <PageHeader
        eyebrow="Pipeline"
        title="Deal journey"
        subtitle="Every lead, from first call to signed contract."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {switcher}
            {founder && <Button variant="ghost" icon={<SlidersHorizontal className="size-4" />} onClick={() => setEditing(true)}>Edit steps</Button>}
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add prospect</Button>
          </div>
        }
      />

      {/* Headline numbers: one quiet strip */}
      <Card className="mb-6 grid grid-cols-2 divide-line p-0 max-lg:divide-y lg:grid-cols-4 lg:divide-x" spotlight={false}>
        <Figure label="Open deals" value={open} />
        <Figure label="In meetings & proposals" value={inMeetings} className="max-lg:border-l max-lg:border-line" />
        <Figure label={won?.label ?? "Contract signed"} value={wonCount} accent="#059669" />
        <Figure label="Win rate" value={winRate} suffix="%" hint="Won vs lost" className="max-lg:border-l max-lg:border-line" />
      </Card>

      {/* Stages */}
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <p className="text-[11px] font-semibold tracking-[0.14em] text-muted uppercase">Stages</p>
        <div className="flex items-center gap-4 text-xs font-semibold">
          {step && <button onClick={() => setStep(null)} className="text-muted hover:text-fg">Show all</button>}
          {founder && <button onClick={() => setEditing(true)} className="flex items-center gap-1 text-accent hover:underline"><Plus className="size-3.5" />Add a step</button>}
        </div>
      </div>
      <Card className="mb-8 overflow-hidden p-0" spotlight={false}>
        <div className="scroll-x-fade overflow-x-auto">
          <div className="flex min-w-max divide-x divide-line lg:min-w-0">
            {data.isLoading && !d
              ? Array.from({ length: 8 }).map((_, i) => <div key={i} className="flex-1 p-5"><Skeleton className="h-16 min-w-24" /></div>)
              : steps.map((s, i) => (
                  <StageColumn
                    key={s.id}
                    step={s}
                    count={d?.counts[s.id] ?? 0}
                    rate={i > 0 && reached[i - 1] ? Math.round((reached[i] / reached[i - 1]) * 100) : null}
                    active={step === s.id}
                    dim={!!step && step !== s.id}
                    onClick={() => setStep(step === s.id ? null : s.id)}
                    index={i}
                  />
                ))}
            {d && (
              <StageColumn
                step={{ id: "lost", system_key: null, label: "Lost", description: "Not going ahead", color: "#94a3b8", position: 99999 }}
                count={lost}
                rate={null}
                active={step === "lost"}
                dim={!!step && step !== "lost"}
                onClick={() => setStep(step === "lost" ? null : "lost")}
                index={steps.length}
                muted
              />
            )}
          </div>
        </div>
      </Card>

      {/* Find and filter */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-72">
          <Input icon={<Search className="size-4" />} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a lead: name, company, phone, city" className="h-11 rounded-2xl" />
        </div>
        {!rep && <Tabs value={scope} onChange={setScope} items={[{ value: "all", label: "Everyone" }, { value: "mine", label: "Mine" }]} />}
        {!rep && (
          <Select value={owner} onChange={(e) => setOwner(e.target.value)} className="h-11 w-auto min-w-40 rounded-2xl">
            <option value="">Any owner</option>
            {(people.data?.users ?? []).filter((u) => u.status === "active" && u.role !== "founder").map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
          </Select>
        )}
        <Select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="h-11 w-auto min-w-44 rounded-2xl">
          <option value="advanced">Furthest along</option>
          <option value="recent">Recently in touch</option>
          <option value="waiting">Waiting longest</option>
          <option value="name">Name A–Z</option>
        </Select>
      </div>

      {/* The leads */}
      <Card className="overflow-hidden p-0" spotlight={false}>
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
          <p className="text-sm text-muted">
            <b className="font-semibold text-fg tabular-nums">{(d?.total ?? 0).toLocaleString("en-IN")}</b>{" "}
            {step === "lost" ? "lost leads" : activeStep ? <>on <span className="font-semibold text-fg">{activeStep.label}</span></> : "leads"}
            {dq && <> matching “{dq}”</>}
          </p>
          <p className="hidden text-xs text-subtle sm:block">Move puts a lead on any step</p>
        </div>
        <div className="hidden grid-cols-[minmax(0,1.4fr)_minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,1fr)_auto] gap-6 border-b border-line bg-sunken/40 px-5 py-2.5 text-[11px] font-semibold tracking-[0.12em] text-subtle uppercase lg:grid">
          <span>Lead</span><span>Stage</span><span>Owner</span><span>Next</span><span className="w-[124px]" />
        </div>
        {data.isLoading && !d ? (
          <div className="divide-y divide-line">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="px-5 py-4"><Skeleton className="h-10" /></div>)}</div>
        ) : !d?.rows.length ? (
          <Empty icon={<Users className="size-6" />} title={dq ? `Nobody matches “${dq}”` : "No leads here"} body={dq ? "Try part of the name, the company or the phone number." : "When a lead reaches this step, it shows up here."} />
        ) : (
          <div className="divide-y divide-line">
            {d.rows.map((l, i) => (
              <LeadRow key={l.id} lead={l} steps={steps} index={indexOf.get(l.step_id ?? "") ?? -1} delay={Math.min(i, 10) * 0.02} onOpen={() => nav(`/${user?.portal}/contacts/${l.id}`)} onMove={() => setMoving(l)} />
            ))}
          </div>
        )}
        {d && d.rows.length < d.total && (
          <div className="border-t border-line p-4 text-center">
            <Button variant="ghost" loading={data.isFetching} onClick={() => setPages((p) => p + 1)}>Show more · {(d.total - d.rows.length).toLocaleString("en-IN")} left</Button>
          </div>
        )}
      </Card>

      <MoveToStep open={!!moving} onClose={() => setMoving(null)} contact={moving} currentStepId={moving?.step_id} />
      {founder && <StepsEditor open={editing} onClose={() => setEditing(false)} />}
      <AddProspect open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}

function Figure({ label, value, suffix, hint, accent, className }: { label: string; value: number | null; suffix?: string; hint?: string; accent?: string; className?: string }) {
  return (
    <div className={cn("px-5 py-5 md:px-6", className)}>
      <p className="text-[11px] font-semibold tracking-[0.14em] text-muted uppercase">{label}</p>
      <p className="mt-2 text-3xl font-semibold tracking-tight text-fg tabular-nums md:text-[34px]" style={accent && value ? { color: accent } : undefined}>
        {value == null ? <span className="text-subtle">—</span> : <Counter value={value} suffix={suffix} />}
      </p>
      {hint && <p className="mt-0.5 text-xs text-subtle">{hint}</p>}
    </div>
  );
}

function StageColumn({ step, count, rate, active, dim, onClick, index, muted }: { step: JourneyStep; count: number; rate: number | null; active: boolean; dim: boolean; onClick: () => void; index: number; muted?: boolean }) {
  return (
    <motion.button
      initial={{ opacity: 0 }}
      animate={{ opacity: dim ? 0.45 : 1 }}
      transition={{ delay: index * 0.03, duration: 0.4 }}
      onClick={onClick}
      title={[step.label, step.description].filter(Boolean).join(" · ")}
      className={cn("group relative w-[132px] shrink-0 px-4 pt-4 pb-4 text-left transition-colors lg:w-auto lg:min-w-0 lg:flex-1", active ? "bg-sunken/70" : "hover:bg-sunken/40")}
    >
      <motion.span className="absolute inset-x-0 top-0 h-[3px]" style={{ background: step.color }} initial={false} animate={{ opacity: active ? 1 : muted ? 0.25 : 0.55 }} />
      <span className="block truncate text-[12px] font-medium text-muted group-hover:text-fg">{step.label}</span>
      <span className={cn("mt-1.5 block text-2xl font-semibold tracking-tight tabular-nums", muted ? "text-muted" : "text-fg")}><Counter value={count} /></span>
      <span className="mt-1 block h-4 truncate text-[11px] whitespace-nowrap text-subtle tabular-nums" title={rate != null ? `${rate}% of leads moved on from the step before` : undefined}>
        {rate != null ? <>→ {rate}%<span className="max-lg:inline lg:hidden"> moved on</span></> : ""}
      </span>
    </motion.button>
  );
}

/** When the lead reached a step, as far as the CRM knows. */
function stepDate(l: Lead, s: JourneyStep): string | null {
  if (!s.system_key) return l.step_dates?.[s.id] ?? null;
  if (s.system_key === "initial_call") return l.first_call_at;
  if (s.system_key === "qualified") return l.qualified_at;
  if (s.system_key === "won") return l.won_at;
  const stage = MEET_STAGE[s.system_key];
  return stage ? [...l.meetings].reverse().find((x) => x.stage === stage)?.at ?? null : null;
}

function LeadRow({ lead: l, steps, index, delay, onOpen, onMove }: { lead: Lead; steps: JourneyStep[]; index: number; delay: number; onOpen: () => void; onMove: () => void }) {
  const lost = ["closed_lost", "disqualified"].includes(l.status);
  const current = index >= 0 ? steps[index] : null;
  const color = lost ? "#94a3b8" : current?.color ?? "#94a3b8";
  const upcoming = l.meetings.find((m) => m.status === "scheduled" && new Date(m.at) > new Date());
  const days = Math.max(0, Math.floor((Date.now() - new Date(l.since).getTime()) / 86_400_000));
  const overdue = l.next_task_at && new Date(l.next_task_at) < new Date();
  const next = upcoming
    ? { text: `${MEET_LABEL[upcoming.stage] ?? "Meeting"} · ${fmtDateTime(upcoming.at)}`, strong: true }
    : l.next_task_at
      ? { text: `Follow-up · ${fmtDateTime(l.next_task_at)}`, strong: false }
      : l.last_contacted_at
        ? { text: `Last touch ${ago(l.last_contacted_at)}`, strong: false }
        : { text: "Not contacted yet", strong: false };
  const sub = [l.designation, l.company_name].filter(Boolean).join(" · ") || l.city || "—";

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ delay, duration: 0.3 }}
      onClick={onOpen}
      className="group cursor-pointer px-5 py-4 transition-colors hover:bg-sunken/40 lg:grid lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,1fr)_auto] lg:items-center lg:gap-6"
    >
      {/* Lead */}
      <div className="flex min-w-0 items-center gap-3">
        <Avatar name={l.full_name} size={36} hue={215} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold text-fg group-hover:text-accent">{l.full_name}</p>
          <p className="truncate text-[13px] text-muted">{sub}</p>
        </div>
        {/* Actions on phones sit on the name row */}
        <div className="flex items-center gap-1.5 lg:hidden" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" icon={<Route className="size-4" />} onClick={onMove} aria-label={`Move ${l.full_name}`}>Move</Button>
          {!l.do_not_contact && l.phone_key && <CallButton size="sm" label="" contact={{ id: l.id, full_name: l.full_name, company_name: l.company_name, phone_key: l.phone_key }} />}
        </div>
      </div>

      {/* Stage */}
      <div className="mt-3 min-w-0 lg:mt-0">
        <p className="flex items-baseline gap-2 text-[13px]">
          <span className="inline-flex items-center gap-1.5 font-medium text-fg"><span className="size-2 rounded-full" style={{ background: color }} />{lost ? "Lost" : current?.label ?? "—"}</span>
          <span className="text-subtle">{days === 0 ? "today" : `${days}d`}</span>
        </p>
        <div className="mt-2 flex max-w-[260px] gap-[3px]">
          {steps.map((s, i) => {
            const at = stepDate(l, s);
            return (
              <span
                key={s.id}
                title={`${s.label}${at ? ` · ${fmtDate(at)}` : ""}`}
                className="h-1 flex-1 rounded-full"
                style={{ background: !lost && i <= index ? s.color : "var(--color-line, #e5e9f0)", opacity: !lost && i <= index ? (i === index ? 1 : 0.55) : 1 }}
              />
            );
          })}
        </div>
      </div>

      {/* Owner */}
      <div className="mt-3 flex min-w-0 items-center gap-2 text-[13px] lg:mt-0">
        {l.owner_name ? (
          <>
            <Avatar name={l.owner_name} hue={l.owner_hue ?? undefined} size={22} />
            <span className="truncate text-fg">{l.owner_name.split(" ")[0]}{l.legion_name ? <span className="text-muted"> · {l.legion_name.split(" ")[0]}</span> : null}</span>
          </>
        ) : (
          <span className="text-subtle">Unassigned</span>
        )}
        {/* Next step sits beside the owner on phones */}
        <span className={cn("ml-auto truncate lg:hidden", overdue ? "text-danger" : next.strong ? "text-fg" : "text-muted")}>{next.text}</span>
      </div>

      {/* Next */}
      <p className={cn("hidden truncate text-[13px] lg:block", overdue ? "font-medium text-danger" : next.strong ? "font-medium text-fg" : "text-muted")}>{next.text}</p>

      {/* Actions */}
      <div className="hidden w-[124px] items-center justify-end gap-1.5 lg:flex" onClick={(e) => e.stopPropagation()}>
        <Button size="sm" variant="ghost" icon={<Route className="size-4" />} onClick={onMove}>Move</Button>
        {!l.do_not_contact && l.phone_key && <CallButton size="sm" label="" contact={{ id: l.id, full_name: l.full_name, company_name: l.company_name, phone_key: l.phone_key }} />}
      </div>
    </motion.div>
  );
}
