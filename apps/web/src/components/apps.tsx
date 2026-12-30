import { Briefcase, ChevronsUpDown, LayoutGrid, Mail, Users2 } from "lucide-react";
import { useState } from "react";
import { useAuth } from "../lib/auth";
import { BASE } from "../lib/base";
import { cn } from "../lib/format";
import { Popover } from "./ui";

/**
 * Moves between the apps on the single Focus Realm website: the same button, in the same place,
 * as in the Workspace and the HR console. Plain <a>: each app is a separate site behind the same
 * address, so it is a full page load. /launch/... signs people in to the other app and re-checks
 * their access there, so this list only decides what is worth showing.
 */
function useApps() {
  const { user, meta } = useAuth();
  // Off the website, or a login made here for someone without a Workspace account: nowhere to go.
  if (!BASE || !meta?.workspaceSignIn || !user || user.employee_code.startsWith("LG-")) return [];
  return [
    { href: "/", label: "Workspace", icon: LayoutGrid },
    ...(user.role === "founder" ? [{ href: "/launch/hr", label: "HR console", icon: Users2 }] : []),
    { href: "/launch/mail", label: "Mail Merge", icon: Mail },
  ];
}

const item = "flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px]";

export function AppSwitcher() {
  const apps = useApps();
  const [open, setOpen] = useState(false);
  if (apps.length === 0) return null;
  return (
    <div className="relative hidden shrink-0 sm:block">
      <button
        type="button"
        aria-label="Switch app"
        aria-expanded={open}
        // The popover closes on any press outside it. This press is the button's own to handle, or it would reopen.
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => setOpen((o) => !o)}
        className="flex h-9 items-center gap-2 rounded-[10px] border border-line bg-surface px-3 text-[13px] font-medium text-muted shadow-xs transition hover:border-line-strong hover:text-fg"
      >
        <Briefcase className="size-4 text-subtle" aria-hidden />
        <span>Sales CRM</span>
        <ChevronsUpDown className="size-3.5 text-subtle" aria-hidden />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} align="left" className="w-56 rounded-xl p-1">
        <p className="px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wider text-subtle uppercase">Focus Realm</p>
        <p className={cn(item, "text-fg opacity-50")}>
          <Briefcase className="size-4 text-subtle" aria-hidden /> Sales CRM
          <span className="ml-auto text-[11px] font-medium text-subtle">Current</span>
        </p>
        <div className="-mx-1 my-1 h-px bg-line" />
        {apps.map((app) => (
          <a key={app.href} href={app.href} className={cn(item, "text-fg transition hover:bg-surface-hover focus-visible:bg-surface-hover")}>
            <app.icon className="size-4 text-subtle" aria-hidden /> {app.label}
          </a>
        ))}
      </Popover>
    </div>
  );
}

/** The same links for the phone menu. */
export function AppLinks() {
  const apps = useApps();
  if (apps.length === 0) return null;
  return (
    <div className="space-y-1.5 border-t border-line p-3 lg:hidden">
      <p className="px-1 text-[11px] font-semibold tracking-wider text-subtle uppercase">Switch app</p>
      {apps.map((app) => (
        <a key={app.href} href={app.href} className="flex h-11 items-center gap-2.5 rounded-xl border border-line bg-surface px-3 text-[13.5px] font-medium text-fg">
          <app.icon className="size-4 text-subtle" aria-hidden /> {app.label}
        </a>
      ))}
    </div>
  );
}
