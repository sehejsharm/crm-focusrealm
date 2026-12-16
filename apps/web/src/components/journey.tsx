import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { ArrowDown, ArrowUp, Check, Flag, Lock, Plus, Route, Trash2, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { cn } from "../lib/format";
import { celebrate } from "./motion";
import { useToast } from "./toast";
import { Button, Drawer, Input, Modal, Select, Textarea } from "./ui";

/** One step of the deal journey (built-in when system_key is set). */
export interface JourneyStep {
  id: string;
  system_key: string | null;
  label: string;
  description: string | null;
  color: string;
  position: number;
}

export const STEP_COLORS = ["#94a3b8", "#38a3f0", "#1a6ae0", "#4f46e5", "#6d28d9", "#7c3aed", "#db2777", "#e11d48", "#d97706", "#0d9488", "#059669"];

export function useSteps() {
  return useQuery({ queryKey: ["pipeline-steps"], queryFn: () => api.get<{ steps: JourneyStep[] }>("/pipeline/steps"), staleTime: 60_000 });
}

/** Everything that shows a lead's place in the pipeline. */
function invalidateJourney(qc: ReturnType<typeof useQueryClient>) {
  for (const k of ["journey", "pipeline-steps", "board", "contacts", "contact", "dash"]) qc.invalidateQueries({ queryKey: [k] });
}

// ------------------------------------------------------------- move a lead

/**
 * Pick any step for a lead, from the pipeline, the Prospects list or the
 * prospect's own page. Built-in steps follow the CRM's rules (the server
 * says why when a move isn't allowed yet); added steps are set directly.
 */
export function MoveToStep({ open, onClose, contact, currentStepId }: {
  open: boolean;
  onClose: () => void;
  contact: { id: string; full_name: string; company_name?: string | null } | null;
  currentStepId?: string | null;
}) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const steps = useSteps();
  const [pick, setPick] = useState<string | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (open) {
      setPick(null);
      setNote("");
    }
  }, [open, contact?.id]);
  const list = steps.data?.steps ?? [];
  const chosen = pick === "lost" ? null : list.find((s) => s.id === pick);
  const canLose = user?.role === "founder" || user?.role === "legion";

  const move = useMutation({
    mutationFn: () => api.post(`/contacts/${contact!.id}/journey`, { stepId: pick, note: note.trim() || null }),
    onSuccess: () => {
      if (chosen?.system_key === "won") celebrate();
      toast({ kind: "success", title: pick === "lost" ? `${contact!.full_name} marked lost` : `${contact!.full_name} → ${chosen?.label}` });
      invalidateJourney(qc);
      onClose();
    },
    onError: (e) => toast({ kind: "error", title: "Can't move yet", body: (e as Error).message }),
  });

  return (
    <Modal
      open={open && !!contact}
      onClose={onClose}
      title={`Move ${contact?.full_name ?? ""}`}
      subtitle={contact?.company_name ?? "Pick the step this lead is on now"}
      icon={<Route className="size-5" />}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant={pick === "lost" ? "danger" : "primary"} disabled={!pick || pick === currentStepId} loading={move.isPending} onClick={() => move.mutate()}>
            {pick === "lost" ? "Mark as lost" : chosen ? `Move to ${chosen.label}` : "Pick a step"}
          </Button>
        </>
      }
    >
      <ol className="relative space-y-1">
        <span className="absolute top-4 bottom-4 left-[19px] w-0.5 bg-line" aria-hidden />
        {list.map((s, i) => {
          const current = s.id === currentStepId;
          const on = s.id === pick;
          return (
            <motion.li key={s.id} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.025 }}>
              <button
                type="button"
                onClick={() => setPick(s.id)}
                className={cn("relative flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition", on ? "bg-accent-soft" : "hover:bg-surface-hover")}
              >
                <span className="relative z-10 grid size-6 shrink-0 place-items-center rounded-full ring-4 ring-surface" style={{ background: s.color }}>
                  {(on || current) && <Check className="size-3.5 text-white" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-sm font-semibold text-fg">
                    {s.label}
                    {current && <span className="rounded-full bg-sunken px-2 py-0.5 text-[10.5px] font-semibold text-muted">Now</span>}
                  </span>
                  {s.description && <span className="block truncate text-xs text-muted">{s.description}</span>}
                </span>
              </button>
            </motion.li>
          );
        })}
      </ol>
      {canLose && (
        <button type="button" onClick={() => setPick("lost")} className={cn("mt-2 flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left text-sm font-semibold transition", pick === "lost" ? "bg-danger-soft text-danger" : "text-muted hover:bg-surface-hover")}>
          <XCircle className="size-6 shrink-0" /> Lost / not going ahead
        </button>
      )}
      <AnimatePresence>
        {pick && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
            <Textarea className="mt-3 min-h-16" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note (optional): e.g. proposal emailed, contract value, who signs" />
          </motion.div>
        )}
      </AnimatePresence>
    </Modal>
  );
}

// ---------------------------------------------------------- edit the steps

/** Founders: rename, recolour, add, reorder and remove pipeline steps. */
export function StepsEditor({ open, onClose, addAfter }: { open: boolean; onClose: () => void; addAfter?: string | null }) {
  const qc = useQueryClient();
  const toast = useToast();
  const steps = useSteps();
  const list = steps.data?.steps ?? [];
  const [label, setLabel] = useState("");
  const [desc, setDesc] = useState("");
  const [after, setAfter] = useState<string>("");
  const [color, setColor] = useState(STEP_COLORS[9]);
  const labelRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open || !list.length) return;
    const lastBeforeWon = [...list].reverse().find((s) => s.system_key !== "won");
    setAfter(addAfter && list.find((s) => s.id === addAfter && s.system_key !== "won") ? addAfter : lastBeforeWon?.id ?? "");
    if (addAfter) setTimeout(() => labelRef.current?.focus(), 350);
  }, [open, addAfter, list.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const done = (title: string) => {
    invalidateJourney(qc);
    toast({ kind: "success", title });
  };
  const fail = (e: unknown) => toast({ kind: "error", title: "Couldn't save", body: (e as Error).message });
  const add = useMutation({
    mutationFn: () => api.post("/pipeline/steps", { label, description: desc || null, color, afterId: after }),
    onSuccess: () => {
      done(`Added “${label}”`);
      setLabel("");
      setDesc("");
    },
    onError: fail,
  });
  const update = useMutation({ mutationFn: (v: { id: string; label?: string; description?: string | null; color?: string }) => api.patch(`/pipeline/steps/${v.id}`, v), onSuccess: () => done("Saved"), onError: fail });
  const shift = useMutation({ mutationFn: (v: { id: string; dir: "up" | "down" }) => api.post(`/pipeline/steps/${v.id}/shift`, { dir: v.dir }), onSuccess: () => invalidateJourney(qc), onError: fail });
  const remove = useMutation({
    mutationFn: (id: string) => api.del<{ movedBack: number }>(`/pipeline/steps/${id}`),
    onSuccess: (r) => done(r.movedBack ? `Step removed · ${r.movedBack} lead${r.movedBack === 1 ? "" : "s"} moved back to their built-in step` : "Step removed"),
    onError: fail,
  });

  return (
    <Drawer open={open} onClose={onClose} title="Pipeline steps" width={520}>
      <p className="text-sm text-muted">
        Every lead moves through these steps, top to bottom. <b className="text-fg">Built-in steps</b> <Lock className="inline size-3.5 -translate-y-px" /> move
        by themselves from calls, qualification, Legion meetings and closing; you can rename and recolour them. <b className="text-fg">Your own steps</b> (like
        Proposal sent) can go anywhere in between: move leads into them with <b className="text-fg">Move</b>.
      </p>
      <ol className="mt-4 space-y-2">
        {list.map((s, i) => (
          <motion.li layout key={s.id} className="rounded-2xl border border-line bg-surface p-3">
            <div className="flex items-center gap-2">
              <ColorPick value={s.color} onChange={(c) => update.mutate({ id: s.id, color: c })} />
              <Input
                key={`${s.id}-${s.label}`}
                defaultValue={s.label}
                aria-label="Step name"
                className="h-9 flex-1 font-semibold"
                onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== s.label && update.mutate({ id: s.id, label: e.target.value.trim() })}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              />
              {s.system_key ? (
                <span title="Built-in: moves by itself" className="grid size-8 place-items-center text-subtle"><Lock className="size-4" /></span>
              ) : (
                <>
                  <button aria-label="Move up" disabled={i <= 1} onClick={() => shift.mutate({ id: s.id, dir: "up" })} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-surface-hover disabled:opacity-30"><ArrowUp className="size-4" /></button>
                  <button aria-label="Move down" disabled={i >= list.length - 2} onClick={() => shift.mutate({ id: s.id, dir: "down" })} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-surface-hover disabled:opacity-30"><ArrowDown className="size-4" /></button>
                  <button aria-label="Remove step" onClick={() => confirm(`Remove “${s.label}”? Leads on it go back to their built-in step.`) && remove.mutate(s.id)} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-danger-soft hover:text-danger"><Trash2 className="size-4" /></button>
                </>
              )}
            </div>
            <Input
              key={`${s.id}-d-${s.description}`}
              defaultValue={s.description ?? ""}
              placeholder="What it means (optional)"
              aria-label="Step description"
              className="mt-2 h-8 text-xs"
              onBlur={(e) => e.target.value.trim() !== (s.description ?? "") && update.mutate({ id: s.id, description: e.target.value.trim() || null })}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
          </motion.li>
        ))}
      </ol>

      <div className="mt-5 rounded-2xl border border-dashed border-brand-400 bg-accent-soft/40 p-4">
        <p className="flex items-center gap-2 text-sm font-bold text-fg"><Plus className="size-4 text-accent" /> Add a step</p>
        <div className="mt-3 space-y-2.5">
          <Input ref={labelRef} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Site visit, Proposal sent, Negotiation" maxLength={60} />
          <Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="What it means (optional)" maxLength={200} />
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-muted">Comes after</span>
            <Select value={after} onChange={(e) => setAfter(e.target.value)} className="h-9 min-w-0 flex-1">
              {list.filter((s) => s.system_key !== "won").map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </Select>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {STEP_COLORS.map((c) => (
              <button key={c} type="button" aria-label={`Colour ${c}`} onClick={() => setColor(c)} className={cn("size-7 rounded-full transition", color === c ? "ring-2 ring-fg ring-offset-2 ring-offset-surface" : "hover:scale-110")} style={{ background: c }} />
            ))}
          </div>
          <Button variant="primary" className="w-full" icon={<Flag className="size-4" />} disabled={!label.trim() || !after} loading={add.isPending} onClick={() => add.mutate()}>
            Add “{label.trim() || "step"}”
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

function ColorPick({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const fn = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", fn);
    return () => document.removeEventListener("mousedown", fn);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-label="Change colour" onClick={() => setOpen((o) => !o)} className="size-8 rounded-xl ring-1 ring-black/10" style={{ background: value }} />
      <AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="absolute top-full left-0 z-50 mt-1.5 grid w-44 grid-cols-6 gap-1.5 rounded-xl border border-line bg-surface p-2 shadow-lg">
            {STEP_COLORS.map((c) => (
              <button key={c} type="button" aria-label={`Colour ${c}`} onClick={() => { onChange(c); setOpen(false); }} className={cn("size-6 rounded-full", c === value && "ring-2 ring-fg ring-offset-1 ring-offset-surface")} style={{ background: c }} />
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
