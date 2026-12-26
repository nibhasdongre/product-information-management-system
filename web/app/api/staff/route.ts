// Staff accounts. Every handler first confirms the caller is an active admin (requireAdmin), then calls the
// database as that admin. Only the invite uses the secret key; roles and active flags are set in the database.
import { adminClient, json, requireAdmin } from "@/lib/server";

const ROLES = ["reviewer", "admin"];
type Account = { user_id: string; email: string; role: string; active: boolean };

// Invite a new person. They get an email with a link to set their password (app/reset).
export async function POST(req: Request) {
  const auth = await requireAdmin(req);
  if ("error" in auth) return auth.error;
  const body = (await req.json().catch(() => null)) as { email?: string; role?: string } | null;
  const email = (body?.email ?? "").trim().toLowerCase();
  const role = body?.role ?? "";
  if (!email || !ROLES.includes(role)) return json({ error: "Give an email and a role (reviewer or admin)." }, 400);

  const origin = new URL(req.url).origin;
  const invite = await adminClient().auth.admin.inviteUserByEmail(email, { redirectTo: `${origin}/reset` });
  // An account that already exists in Auth is fine: it only needs its staff row.
  if (invite.error && !/already/i.test(invite.error.message)) return json({ error: invite.error.message }, 400);

  const { data, error } = await auth.client.rpc("admin_add_user", { user_email: email, user_role: role });
  if (error) return json({ error: error.message }, 400);
  return json(data, 201);
}

// Change a person's role, or deactivate or reactivate them. Nothing is deleted.
export async function PATCH(req: Request) {
  const auth = await requireAdmin(req);
  if ("error" in auth) return auth.error;
  const body = (await req.json().catch(() => null)) as { user_id?: string; role?: string; active?: boolean } | null;
  if (!body?.user_id) return json({ error: "Say which person." }, 400);

  const list = await auth.client.rpc("admin_list_users");
  if (list.error) return json({ error: list.error.message }, 400);
  const current = (list.data as Account[]).find((a) => a.user_id === body.user_id);
  if (!current) return json({ error: "No such person." }, 404);

  const role = body.role ?? current.role;
  const active = body.active ?? current.active;
  const { data, error } = await auth.client.rpc("admin_set_user", {
    uid: body.user_id, new_role: role, is_active: active,
  });
  if (error) return json({ error: error.message }, 400);
  return json(data);
}
