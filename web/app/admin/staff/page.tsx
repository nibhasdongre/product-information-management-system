"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, rpc, useMe } from "@/lib/auth";

type Account = { user_id: string; email: string; role: "reviewer" | "admin"; active: boolean };

export default function StaffPage() {
  const auth = useMe(true);
  const [people, setPeople] = useState<Account[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"reviewer" | "admin">("reviewer");

  async function load() {
    setPeople(await rpc<Account[]>("admin_list_users"));
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (auth.status === "ready") load().catch((e: Error) => setError(e.message));
  }, [auth.status]);

  async function run(action: () => Promise<unknown>, done: string) {
    setError("");
    setNotice("");
    try {
      await action();
      setNotice(done);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (auth.status === "loading") return <main className="empty">Loading…</main>;
  if (auth.status === "signed_out") return <main className="empty">Please <Link href="/">sign in</Link> first.</main>;
  if (auth.status === "denied") return <main className="empty">{auth.message}</main>;

  return (
    <>
      <header className="topbar">
        <h1>Catalogue review</h1>
        <span className="muted" style={{ marginLeft: 8 }}>Staff</span>
        <span className="spacer" />
        <Link className="btn small" href="/admin">Back to dashboard</Link>
        <span className="muted">{auth.me.email}</span>
        <span className="badge">{auth.me.role}</span>
      </header>
      <main className="page">
        {error && <p className="alert" role="alert">{error}</p>}
        {notice && <p role="status" className="muted">{notice}</p>}
        <div className="card" style={{ padding: 16, marginBottom: 12 }}>
          <h3 style={{ marginTop: 0 }}>Add a person</h3>
          <p className="muted" style={{ marginTop: 0 }}>They get an email with a link to set their password.</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input className="input" style={{ width: 280 }} type="email" placeholder="Enter email-id" value={email}
              onChange={(e) => setEmail(e.target.value)} aria-label="Email" />
            <select className="input" style={{ width: 140 }} value={role} onChange={(e) => setRole(e.target.value as "reviewer" | "admin")} aria-label="Role">
              <option value="reviewer">Reviewer</option>
              <option value="admin">Admin</option>
            </select>
            <button className="btn primary small" disabled={!email}
              onClick={() => run(async () => { await api("/api/staff", "POST", { email, role }); setEmail(""); }, "Invited.")}>
              Invite
            </button>
          </div>
        </div>
        <div className="card">
          <table className="table">
            <thead><tr><th>Email</th><th>Role</th><th>Status</th><th /></tr></thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.user_id}>
                  <td>{p.email}</td>
                  <td>
                    <select className="input" style={{ width: 130 }} value={p.role} aria-label={`Role for ${p.email}`}
                      onChange={(e) => run(() => api("/api/staff", "PATCH", { user_id: p.user_id, role: e.target.value }), `Saved ${p.email}.`)}>
                      <option value="reviewer">Reviewer</option>
                      <option value="admin">Admin</option>
                    </select>
                  </td>
                  <td>{p.active ? <span className="badge ok">Active</span> : <span className="badge">Deactivated</span>}</td>
                  <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                    <button className="btn small"
                      onClick={() => run(() => api("/api/staff", "PATCH", { user_id: p.user_id, active: !p.active }),
                        p.active ? `Deactivated ${p.email}.` : `Reactivated ${p.email}.`)}>
                      {p.active ? "Deactivate" : "Reactivate"}
                    </button>{" "}
                    <button className="btn small" disabled={!p.active}
                      onClick={() => run(() => api("/api/staff/reset-password", "POST", { user_id: p.user_id }), `Recovery email sent to ${p.email}.`)}>
                      Reset password
                    </button>{" "}
                    <Link className="btn small" href={`/admin/staff/${p.user_id}/logs`}>Logs</Link>
                  </td>
                </tr>
              ))}
              {people.length === 0 && <tr><td colSpan={4} className="muted">No one yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </main>
    </>
  );
}
