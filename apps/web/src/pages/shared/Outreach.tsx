import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import { ClipboardCheck, Send, Users } from "lucide-react";
import { useState } from "react";
import { openLogCalls } from "../../components/logcalls";
import { Counter } from "../../components/motion";
import { istDay, openLogOutreach } from "../../components/outreach";
import { Avatar, Button, Card, Empty, PageHeader, Skeleton, Tabs } from "../../components/ui";
import { api, qs } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { cn, fmtDate } from "../../lib/format";

/** The four outreach channels, in a fixed order with fixed colours. */
const CHANNELS = [
  { key: "calls", label: "Calls", color: "#1a6ae0" },
  { key: "email", label: "Emails", color: "#d97706" },
  { key: "linkedin", label: "LinkedIn", color: "#7c3aed" },
  { key: "whatsapp", label: "WhatsApp", color: "#10a37f" },
] as const;
type Key = (typeof CHANNELS)[number]["key"];
type Counts = Record<Key, number>;

interface Summary {
  totals: Counts;
  people: (Counts & { id: string; full_name: string; avatar_hue: number; role: string; active_days: number })[];
  days: (Counts & { day: string })[];
}

const RANGES = { today: 0, week: 6, month: 29 } as const;

/**
 * GTM metrics: everyone's outreach across calls, emails, LinkedIn and
 * WhatsApp. Salespeople see their own; heads, Legion and founders see the
 * whole team. Calls come from call records; the rest is logged daily.
 */
export default function Outreach() {
  const { user } = useAuth();
  const rep = user?.role === "sales_rep";
  const [range, setRange] = useState<keyof typeof RANGES>("week");
  const from = istDay(RANGES[range]);
  const to = istDay(0);
  const q = useQuery({ queryKey: ["outreach-summary", from, to], queryFn: () => api.get<Summary>(`/outreach/summary${qs({ from, to })}`), placeholderData: keepPreviousData });
  const d = q.data;

  // Every day of the range, so quiet days show as gaps rather than vanish.
  const days = Array.from({ length: RANGES[range] + 1 }, (_, i) => istDay(RANGES[range] - i)).map(
    (day) => d?.days.find((x) => x.day === day) ?? { day, calls: 0, email: 0, linkedin: 0, whatsapp: 0 },
  );
  const peak = Math.max(1, ...days.map((x) => x.calls + x.email + x.linkedin + x.whatsapp));

  return (
    <div>
      <PageHeader
        eyebrow="GTM metrics"
        title="Outreach"
        subtitle={rep ? "Your calls, emails, LinkedIn and WhatsApp messages." : "Calls, emails, LinkedIn and WhatsApp messages across the team."}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Tabs value={range} onChange={setRange} items={[{ value: "today", label: "Today" }, { value: "week", label: "7 days" }, { value: "month", label: "30 days" }]} />
            <Button variant="ghost" icon={<ClipboardCheck className="size-4" />} onClick={openLogCalls}>Log calls</Button>
            <Button variant="primary" icon={<Send className="size-4" />} onClick={openLogOutreach}>Log emails & messages</Button>
          </div>
        }
      />

      {/* Totals */}
      <Card className="mb-6 grid grid-cols-2 divide-line p-0 max-lg:divide-y lg:grid-cols-4 lg:divide-x">
        {CHANNELS.map((c, i) => (
          <div key={c.key} className={cn("px-5 py-5 md:px-6", i % 2 === 1 && "max-lg:border-l max-lg:border-line")}>
            <p className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.14em] text-muted uppercase"><span className="size-2 rounded-full" style={{ background: c.color }} />{c.label}</p>
            <p className="mt-2 text-3xl font-semibold tracking-tight text-fg tabular-nums md:text-[34px]">{d ? <Counter value={d.totals[c.key]} /> : "—"}</p>
          </div>
        ))}
      </Card>

      {/* By day */}
      {range !== "today" && (
        <Card className="mb-6 p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-[14px] font-semibold text-fg">By day</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
              {CHANNELS.map((c) => <span key={c.key} className="flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ background: c.color }} />{c.label}</span>)}
            </div>
          </div>
          {q.isLoading && !d ? (
            <Skeleton className="h-40" />
          ) : (
            <div className="flex h-44 items-end gap-[3px] sm:gap-1.5">
              {days.map((x, i) => {
                const total = x.calls + x.email + x.linkedin + x.whatsapp;
                return (
                  <div key={x.day} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end" title={`${fmtDate(x.day, { weekday: "short", day: "numeric", month: "short" })} · ${CHANNELS.map((c) => `${x[c.key]} ${c.label.toLowerCase()}`).join(" · ")}`}>
                    <motion.div
                      className="flex w-full max-w-9 flex-col-reverse gap-[2px] overflow-hidden rounded-t-[4px]"
                      initial={{ height: 0 }}
                      animate={{ height: `${(total / peak) * 100}%` }}
                      transition={{ duration: 0.6, delay: i * 0.015, ease: [0.16, 1, 0.3, 1] }}
                    >
                      {CHANNELS.map((c) => x[c.key] > 0 && <span key={c.key} style={{ background: c.color, flexGrow: x[c.key] }} className="min-h-[2px] w-full group-hover:opacity-80" />)}
                    </motion.div>
                    <span className={cn("mt-1.5 text-[10px] text-subtle tabular-nums", days.length > 10 && i % 3 !== 0 && "invisible")}>{new Date(`${x.day}T12:00:00+05:30`).getDate()}</span>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* By person */}
      <Card className="overflow-hidden p-0">
        <div className="border-b border-line px-5 py-3.5">
          <p className="text-[14px] font-semibold text-fg">{rep ? "Your numbers" : "By person"}</p>
        </div>
        {q.isLoading && !d ? (
          <div className="p-5"><Skeleton className="h-32" /></div>
        ) : !d?.people.length ? (
          <Empty icon={<Users className="size-6" />} title="Nothing logged yet" body="Calls show up as they're made. Log emails, LinkedIn and WhatsApp messages with Log emails & messages." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b border-line bg-sunken/40">
                <tr>
                  <th className="px-5 py-2.5">Person</th>
                  {CHANNELS.map((c) => <th key={c.key} className="px-3 py-2.5 text-right">{c.label}</th>)}
                  <th className="px-3 py-2.5 text-right">Total</th>
                  <th className="px-5 py-2.5 text-right">Active days</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.people.map((p) => {
                  const total = p.calls + p.email + p.linkedin + p.whatsapp;
                  return (
                    <tr key={p.id} className="hover:bg-sunken/40">
                      <td className="px-5 py-3">
                        <span className="flex items-center gap-3">
                          <Avatar name={p.full_name} hue={p.avatar_hue} size={30} />
                          <span className="min-w-0">
                            <span className="block truncate font-semibold text-fg">{p.full_name}</span>
                            <span className="block text-xs text-subtle capitalize">{p.role.replace("_", " ")}</span>
                          </span>
                        </span>
                      </td>
                      {CHANNELS.map((c) => <td key={c.key} className={cn("px-3 py-3 text-right tabular-nums", p[c.key] ? "text-fg" : "text-subtle")}>{p[c.key]}</td>)}
                      <td className="px-3 py-3 text-right font-semibold text-fg tabular-nums">{total}</td>
                      <td className="px-5 py-3 text-right text-muted tabular-nums">{p.active_days}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
