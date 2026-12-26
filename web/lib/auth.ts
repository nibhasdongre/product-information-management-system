"use client";

import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";

export type Me = { user_id: string; email: string; role: "reviewer" | "admin" };

export type AuthState =
  | { status: "loading" }
  | { status: "signed_out" }
  | { status: "denied"; message: string }
  | { status: "ready"; me: Me };

// Who is signed in, and whether they may see this page. The database decides the role; the page only asks.
export function useMe(needAdmin = false): AuthState {
  const [state, setState] = useState<AuthState>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    async function check(session: Session | null) {
      if (!session) {
        if (alive) setState({ status: "signed_out" });
        return;
      }
      const { data, error } = await supabase.rpc("rv_me");
      if (!alive) return;
      if (error) {
        setState({ status: "denied", message: error.message });
        return;
      }
      const me = data as Me;
      if (needAdmin && me.role !== "admin") {
        setState({ status: "denied", message: "This page is for admins." });
        return;
      }
      setState({ status: "ready", me });
    }
    supabase.auth.getSession().then(({ data }) => check(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => check(s));
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, [needAdmin]);

  return state;
}

// A database function, called as the signed-in person. A refusal becomes an Error with the database's message.
export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

// One of our own API routes, with the signed-in person's session token.
export async function api<T = unknown>(path: string, method: "POST" | "PATCH", body: unknown): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token ?? "";
  const res = await fetch(path, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
  return json as T;
}

export const STATE_LABEL: Record<string, { label: string; tone: string }> = {
  not_ready: { label: "Extracting", tone: "" },
  level_1_open: { label: "Review 1 open", tone: "info" },
  level_1_in_progress: { label: "Review 1 in progress", tone: "warn" },
  level_2_open: { label: "Review 2 open", tone: "info" },
  level_2_in_progress: { label: "Review 2 in progress", tone: "warn" },
  done: { label: "Done", tone: "ok" },
};

export function ago(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "–";
}
