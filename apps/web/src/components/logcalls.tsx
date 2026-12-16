import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { Check, ClipboardCheck, Minus, Plus, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api, qs } from "../lib/api";
import { cn, OUTCOMES } from "../lib/format";
import { useToast } from "./toast";
import { Avatar, Button, Input, Modal, Select } from "./ui";

/**
 * Log calls made without the Call button: how many, who (picked from the
 * prospect list) and how each went. Each becomes a normal call record, so it
 * counts in My Day, Team Pulse, the calls list and the daily reports.
 */

const OPEN_EVENT = "fr:log-calls";
export function openLogCalls() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function LogCallsHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const fn = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, fn);
    return () => window.removeEventListener(OPEN_EVENT, fn);
  }, []);
  return <LogCalls open={open} onClose={() => setOpen(false)} />;
}

interface Pick {
  id: string;
  full_name: string;
  company_name: string | null;
  outcome: string;
  notes: string;
}

function dayOptions() {
  const out: { value: string; label: string }[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(Date.now() - i * 86_400_000);
    out.push({ value: String(i), label: i === 0 ? "Today" : i === 1 ? "Yesterday" : d.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" }) });
  }
  return out;
}

function LogCalls({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [count, setCount] = useState(10);
  const [day, setDay] = useState("0");
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [picks, setPicks] = useState<Pick[]>([]);
  const [all, setAll] = useState("");
  useEffect(() => {
    if (open) {
      setPicks([]);
      setQ("");
      setDay("0");
      setAll("");
    }
  }, [open]);
  useEffect(() => {
    const t = setTimeout(() => setDq(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  const list = useQuery({
    queryKey: ["log-calls-list", dq],
    queryFn: () => api.get<{ rows: any[]; total: number }>(`/contacts${qs({ q: dq || undefined, sort: "recent", pageSize: 40 })}`),
    enabled: open,
    placeholderData: keepPreviousData,
  });

  const picked = new Set(picks.map((p) => p.id));
  const toggle = (c: any) =>
    setPicks((ps) => {
      if (ps.some((p) => p.id === c.id)) return ps.filter((p) => p.id !== c.id);
      const next = [...ps, { id: c.id, full_name: c.full_name, company_name: c.company_name, outcome: all, notes: "" }];
      if (next.length > count) setCount(next.length);
      return next;
    });
  const setPick = (id: string, patch: Partial<Pick>) => setPicks((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const missing = picks.filter((p) => !p.outcome).length;

  const save = useMutation({
    mutationFn: () => {
      const back = Number(day);
      const at = back === 0 ? new Date() : new Date(new Date().setHours(18, 0, 0, 0) - back * 86_400_000);
      return api.post<{ logged: number }>("/calls/manual", {
        at: at.toISOString(),
        entries: picks.map((p) => ({ contactId: p.id, outcome: p.outcome, notes: p.notes.trim() || null })),
      });
    },
    onSuccess: (r) => {
      toast({ kind: "success", title: `${r.logged} call${r.logged === 1 ? "" : "s"} logged`, body: "They now count in the calls list and everyone's call numbers." });
      for (const k of ["calls", "dash", "journey", "contacts", "calls-by-person", "board"]) qc.invalidateQueries({ queryKey: [k] });
      onClose();
    },
    onError: (e) => toast({ kind: "error", title: "Couldn't log the calls", body: (e as Error).message }),
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Log calls you made"
      subtitle="Calls made without the Call button, from your own phone or a landline"
      icon={<ClipboardCheck className="size-5" />}
      footer={
        <>
          <span className="mr-auto text-xs text-muted">{missing ? `Pick how ${missing} of the calls went` : picks.length ? "Ready to save" : ""}</span>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!picks.length || missing > 0} loading={save.isPending} onClick={() => save.mutate()}>
            Log {picks.length || ""} call{picks.length === 1 ? "" : "s"}
          </Button>
        </>
      }
    >
      {/* 1 · How many, when */}
      <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
        <div>
          <p className="mb-1.5 text-[13px] font-semibold text-fg">1 · How many calls did you make?</p>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-2xl border border-line-strong bg-surface">
              <button type="button" aria-label="One fewer" onClick={() => setCount((n) => Math.max(1, n - 1))} className="grid size-11 place-items-center text-muted hover:text-fg"><Minus className="size-4" /></button>
              <input
                inputMode="numeric"
                aria-label="Number of calls"
                value={count}
                onChange={(e) => setCount(Math.max(1, Math.min(200, Number(e.target.value.replace(/\D/g, "")) || 1)))}
                className="w-14 bg-transparent text-center text-2xl font-bold text-fg tabular-nums outline-none"
              />
              <button type="button" aria-label="One more" onClick={() => setCount((n) => Math.min(200, n + 1))} className="grid size-11 place-items-center text-muted hover:text-fg"><Plus className="size-4" /></button>
            </div>
            {[5, 10, 15, 20, 30].map((n) => (
              <button key={n} type="button" onClick={() => setCount(Math.max(n, picks.length))} className={cn("rounded-full border px-3 py-1.5 text-xs font-semibold transition", count === n ? "border-brand-500 bg-accent-soft text-accent-soft-fg" : "border-line text-muted hover:text-fg")}>{n}</button>
            ))}
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-[13px] font-semibold text-fg">When</p>
          <Select value={day} onChange={(e) => setDay(e.target.value)} className="h-11 sm:w-48">
            {dayOptions().map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
          </Select>
        </div>
      </div>

      {/* Progress */}
      <div className="mt-4">
        <div className="mb-1 flex items-center justify-between text-xs">
          <span className="font-semibold text-fg">2 · Who did you call?</span>
          <span className={cn("font-semibold tabular-nums", picks.length >= count ? "text-success" : "text-muted")}>{picks.length} of {count} picked</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-sunken">
          <motion.div className="h-full rounded-full bg-gradient-to-r from-brand-400 to-brand-600" animate={{ width: `${Math.min(100, (picks.length / count) * 100)}%` }} />
        </div>
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {/* Search the list */}
        <div className="min-w-0">
          <Input icon={<Search className="size-4" />} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company, phone…" />
          <div className="mt-2 max-h-[38dvh] overflow-y-auto rounded-2xl border border-line md:max-h-80">
            {list.isLoading && <p className="p-4 text-center text-xs text-muted">Loading…</p>}
            {list.data && !list.data.rows.length && <p className="p-4 text-center text-xs text-muted">Nobody matches “{dq}”</p>}
            {list.data?.rows.map((c) => {
              const on = picked.has(c.id);
              return (
                <button key={c.id} type="button" onClick={() => toggle(c)} className={cn("flex w-full items-center gap-2.5 border-b border-line px-3 py-2 text-left last:border-0 transition", on ? "bg-accent-soft/60" : "hover:bg-surface-hover")}>
                  <span className={cn("grid size-5 shrink-0 place-items-center rounded-md border transition", on ? "border-brand-600 bg-brand-600 text-white" : "border-line-strong")}>{on && <Check className="size-3.5" />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-fg">{c.full_name}</span>
                    <span className="block truncate text-xs text-muted">{[c.company_name, c.city].filter(Boolean).join(" · ") || "—"}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* The picked calls and how each went */}
        <div className="min-w-0">
          <div className="mb-2 flex items-center gap-2">
            <span className="text-xs font-semibold text-muted">Set all to</span>
            <Select value={all} onChange={(e) => { setAll(e.target.value); setPicks((ps) => ps.map((p) => ({ ...p, outcome: e.target.value || p.outcome }))); }} className="h-9 min-w-0 flex-1 text-sm">
              <option value="">Choose for each…</option>
              {OUTCOMES.map((o) => <option key={o.key} value={o.key}>{o.emoji} {o.label}</option>)}
            </Select>
          </div>
          <div className="max-h-[38dvh] space-y-2 overflow-y-auto md:max-h-80">
            {!picks.length && <p className="rounded-2xl border border-dashed border-line p-5 text-center text-xs text-muted">Tick the people you called in the list.</p>}
            <AnimatePresence initial={false}>
              {picks.map((p) => (
                <motion.div key={p.id} layout initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -12 }} className={cn("rounded-2xl border p-2.5", p.outcome ? "border-line" : "border-warning/60 bg-warning-soft/30")}>
                  <div className="flex items-center gap-2">
                    <Avatar name={p.full_name} size={26} />
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{p.full_name}</span>
                    <button type="button" aria-label={`Remove ${p.full_name}`} onClick={() => setPicks((ps) => ps.filter((x) => x.id !== p.id))} className="grid size-7 place-items-center rounded-lg text-muted hover:bg-surface-hover"><X className="size-3.5" /></button>
                  </div>
                  <div className="mt-2 grid grid-cols-[1fr_1fr] gap-1.5">
                    <Select value={p.outcome} onChange={(e) => setPick(p.id, { outcome: e.target.value })} className="h-9 text-[13px]" aria-label={`How the call with ${p.full_name} went`}>
                      <option value="">How did it go?</option>
                      {OUTCOMES.map((o) => <option key={o.key} value={o.key}>{o.emoji} {o.label}</option>)}
                    </Select>
                    <Input value={p.notes} onChange={(e) => setPick(p.id, { notes: e.target.value })} placeholder="Note (optional)" className="h-9 text-[13px]" />
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </Modal>
  );
}
