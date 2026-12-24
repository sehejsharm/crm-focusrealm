import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Mail, MessageCircle, Minus, PhoneCall, Plus, Send, UsersRound } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { api, qs } from "../lib/api";
import { cn } from "../lib/format";
import { openLogCalls } from "./logcalls";
import { useToast } from "./toast";
import { Button, Input, Modal, Select } from "./ui";

/**
 * Log a day's outreach that isn't a call: emails, LinkedIn messages and
 * WhatsApp messages sent. Logging the same day again replaces the numbers.
 */

const OPEN_EVENT = "fr:log-outreach";
export function openLogOutreach() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function LogOutreachHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const fn = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, fn);
    return () => window.removeEventListener(OPEN_EVENT, fn);
  }, []);
  return <LogOutreach open={open} onClose={() => setOpen(false)} />;
}

interface DayData {
  day: string;
  email: number;
  linkedin: number;
  whatsapp: number;
  note: string | null;
  calls: number;
  whatsappFromCrm: number;
}

/** Calendar day in India time, n days back. */
export function istDay(back = 0) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() - back * 86_400_000));
}

function dayOptions() {
  return Array.from({ length: 7 }, (_, i) => {
    const value = istDay(i);
    const label = i === 0 ? "Today" : i === 1 ? "Yesterday" : new Date(`${value}T12:00:00+05:30`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" });
    return { value, label };
  });
}

function LogOutreach({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [day, setDay] = useState(istDay());
  const [email, setEmail] = useState(0);
  const [linkedin, setLinkedin] = useState(0);
  const [whatsapp, setWhatsapp] = useState(0);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (open) setDay(istDay());
  }, [open]);
  const current = useQuery({ queryKey: ["outreach-day", day], queryFn: () => api.get<DayData>(`/outreach/day${qs({ day })}`), enabled: open });
  useEffect(() => {
    if (!current.data) return;
    setEmail(current.data.email);
    setLinkedin(current.data.linkedin);
    setWhatsapp(current.data.whatsapp);
    setNote(current.data.note ?? "");
  }, [current.data]);

  const save = useMutation({
    mutationFn: () => api.put<DayData>("/outreach/day", { day, email, linkedin, whatsapp, note: note.trim() || null }),
    onSuccess: () => {
      toast({ kind: "success", title: "Outreach saved", body: `${email} emails · ${linkedin} LinkedIn · ${whatsapp} WhatsApp` });
      for (const k of ["outreach-day", "outreach-summary"]) qc.invalidateQueries({ queryKey: [k] });
      onClose();
    },
    onError: (e) => toast({ kind: "error", title: "Couldn't save", body: (e as Error).message }),
  });
  const d = current.data;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Log your outreach"
      subtitle="Emails, LinkedIn and WhatsApp messages you sent. Saving the same day again replaces the numbers."
      icon={<Send className="size-5" />}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} disabled={current.isLoading} onClick={() => save.mutate()}>Save</Button>
        </>
      }
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[13px] font-semibold text-fg">Which day</span>
        <Select value={day} onChange={(e) => setDay(e.target.value)} className="h-10 w-auto min-w-48">
          {dayOptions().map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      </div>
      <div className="divide-y divide-line rounded-2xl border border-line">
        <CountRow icon={<Mail className="size-4" />} label="Emails sent" value={email} onChange={setEmail} />
        <CountRow icon={<UsersRound className="size-4" />} label="LinkedIn messages" hint="Connection requests and messages" value={linkedin} onChange={setLinkedin} />
        <CountRow
          icon={<MessageCircle className="size-4" />}
          label="WhatsApp messages"
          hint={d?.whatsappFromCrm ? `Sent outside the CRM. ${d.whatsappFromCrm} sent from the CRM are counted automatically.` : "Sent outside the CRM. Ones sent from the CRM count automatically."}
          value={whatsapp}
          onChange={setWhatsapp}
        />
      </div>
      <Input className="mt-3" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional): e.g. campaign, list or template used" maxLength={1000} />
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-sunken/60 px-4 py-3 text-sm">
        <span className="flex items-center gap-2 text-muted"><PhoneCall className="size-4 text-subtle" /><b className="font-semibold text-fg tabular-nums">{d?.calls ?? 0}</b> calls that day, from call records</span>
        <button type="button" onClick={() => { onClose(); openLogCalls(); }} className="text-xs font-semibold text-accent hover:underline">Log calls instead →</button>
      </div>
    </Modal>
  );
}

function CountRow({ icon, label, hint, value, onChange }: { icon: ReactNode; label: string; hint?: string; value: number; onChange: (n: number) => void }) {
  const set = (n: number) => onChange(Math.max(0, Math.min(5000, n)));
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-sunken text-muted">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-fg">{label}</span>
        {hint && <span className="block text-xs text-subtle">{hint}</span>}
      </span>
      <div className="flex shrink-0 items-center rounded-xl border border-line-strong bg-surface">
        <button type="button" aria-label={`One fewer ${label.toLowerCase()}`} onClick={() => set(value - 1)} className="grid size-10 place-items-center text-muted hover:text-fg"><Minus className="size-4" /></button>
        <input
          inputMode="numeric"
          aria-label={label}
          value={value}
          onChange={(e) => set(Number(e.target.value.replace(/\D/g, "")) || 0)}
          className={cn("w-14 bg-transparent text-center text-lg font-semibold tabular-nums outline-none", value ? "text-fg" : "text-subtle")}
        />
        <button type="button" aria-label={`One more ${label.toLowerCase()}`} onClick={() => set(value + 1)} className="grid size-10 place-items-center text-muted hover:text-fg"><Plus className="size-4" /></button>
      </div>
    </div>
  );
}
