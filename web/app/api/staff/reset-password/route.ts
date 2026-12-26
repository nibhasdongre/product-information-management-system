// Sends the Supabase recovery email to a staff member. The person sets their own password from that email
// (app/reset); nothing here sets a password. The admin check comes first.
import { json, publicClient, requireAdmin } from "@/lib/server";

type Account = { user_id: string; email: string; role: string; active: boolean };

export async function POST(req: Request) {
  const auth = await requireAdmin(req);
  if ("error" in auth) return auth.error;
  const body = (await req.json().catch(() => null)) as { user_id?: string } | null;
  if (!body?.user_id) return json({ error: "Say which person." }, 400);

  const list = await auth.client.rpc("admin_list_users");
  if (list.error) return json({ error: list.error.message }, 400);
  const target = (list.data as Account[]).find((a) => a.user_id === body.user_id);
  if (!target) return json({ error: "No such person." }, 404);
  if (!target.active) return json({ error: "Reactivate this person before resetting their password." }, 400);

  const origin = new URL(req.url).origin;
  const sent = await publicClient().auth.resetPasswordForEmail(target.email, { redirectTo: `${origin}/reset` });
  if (sent.error) return json({ error: sent.error.message }, 400);

  const noted = await auth.client.rpc("admin_note_password_reset", { uid: body.user_id });
  if (noted.error) return json({ error: noted.error.message }, 400);
  return json({ ok: true });
}
