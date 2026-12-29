import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BrandLoader, BrandTile } from "../components/brand";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { User } from "../lib/types";

/** Arriving from the Workspace: swaps the one-time ticket in the address for a CRM session. */
export default function Sso() {
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // a ticket works once; React runs effects twice in development
    started.current = true;
    const launch = new URLSearchParams(window.location.search).get("launch") ?? "";
    // Take the ticket out of the address bar and history straight away.
    window.history.replaceState(window.history.state, "", window.location.pathname);
    api
      .post<{ user: User }>("/auth/sso", { launch })
      .then(async (r) => {
        // The "who am I" check the app starts with was sent before the sign-in. If it answers
        // later, its "nobody" would undo this and show the login page: drop it first.
        await qc.cancelQueries({ queryKey: ["me"] });
        qc.removeQueries({ predicate: (q) => !["me", "meta"].includes(String(q.queryKey[0])) });
        setUser(r.user);
        navigate(`/${r.user.portal}`, { replace: true });
      })
      .catch((e: Error) => setProblem(e.message));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!problem) return <BrandLoader label="Opening the CRM" />;
  return (
    <div className="grid min-h-dvh place-items-center bg-bg p-6">
      <div className="w-full max-w-sm text-center">
        <div className="mb-5 flex justify-center"><BrandTile size={44} /></div>
        <h1 className="text-xl font-bold text-fg">The CRM couldn't open</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">{problem}</p>
        <a href="/launch/crm" className="mt-6 flex h-11 items-center justify-center rounded-xl bg-brand-600 text-sm font-semibold text-white transition hover:bg-brand-700">Try again</a>
        <div className="mt-4 flex justify-center gap-5 text-sm font-semibold text-accent">
          <a href="/" className="hover:underline">Back to the Workspace</a>
          <Link to="/login" className="hover:underline">Use a CRM password</Link>
        </div>
      </div>
    </div>
  );
}
