// Server-only helpers for the route handlers under app/api. Nothing here may be imported by a client
// component: the secret key below must never reach the browser.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const PUBLISHABLE = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;

const OPTIONS = { auth: { persistSession: false, autoRefreshToken: false } };

// Runs database functions as the caller, so the database checks who they are and what they may do.
export function userClient(token: string): SupabaseClient {
  return createClient(URL, PUBLISHABLE, {
    ...OPTIONS,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

// The service-role (secret) key: used only for the Auth admin API (inviting users).
export function adminClient(): SupabaseClient {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("SUPABASE_SECRET_KEY is not set in web/.env.local");
  return createClient(URL, key, OPTIONS);
}

// The public client, for calls a signed-out person may make (the recovery email).
export function publicClient(): SupabaseClient {
  return createClient(URL, PUBLISHABLE, OPTIONS);
}

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

// Confirms the caller is an active admin, using the caller's own session token. The database
// answers rv_me only for active users, so a deactivated admin is refused too.
export async function requireAdmin(
  req: Request,
): Promise<{ client: SupabaseClient; userId: string } | { error: Response }> {
  const match = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "");
  if (!match) return { error: json({ error: "Sign in first." }, 401) };
  const client = userClient(match[1]);
  const { data, error } = await client.rpc("rv_me");
  if (error || !data) return { error: json({ error: "You are not an active user." }, 403) };
  const me = data as { user_id: string; role: string };
  if (me.role !== "admin") return { error: json({ error: "Only admins can do this." }, 403) };
  return { client, userId: me.user_id };
}
