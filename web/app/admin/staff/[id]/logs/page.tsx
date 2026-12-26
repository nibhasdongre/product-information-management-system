"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ago, rpc, useMe } from "@/lib/auth";

type Entry = {
  log_id: number; at: string; catalog_id: number | null; catalog_name: string | null;
  level: number | null; action: string; page: number | null; detail: Record<string, unknown> | null;
};

export default function StaffLogs() {
  const uid = useParams<{ id: string }>().id;
  const auth = useMe(true);
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (auth.status === "ready") rpc<Entry[]>("admin_user_logs", { uid }).then(setRows).catch((e: Error) => setError(e.message));
  }, [auth.status, uid]);

  if (auth.status === "loading") return <main className="empty">Loading…</main>;
  if (auth.status === "signed_out") return <main className="empty">Please <Link href="/">sign in</Link> first.</main>;
  if (auth.status === "denied") return <main className="empty">{auth.message}</main>;

  return (
    <>
      <header className="topbar">
        <h1>Catalogue review</h1>
        <span className="muted" style={{ marginLeft: 8 }}>Logs</span>
        <span className="spacer" />
        <Link className="btn small" href="/admin/staff">Back to staff</Link>
        <span className="muted">{auth.me.email}</span>
      </header>
      <main className="page">
        {error && <p className="alert" role="alert">{error}</p>}
        <div className="card">
          <table className="table">
            <thead><tr><th>When</th><th>Document</th><th>Level</th><th>Action</th><th>Page</th><th>Detail</th></tr></thead>
            <tbody>
              {rows?.map((r) => (
                <tr key={r.log_id}>
                  <td>{ago(r.at)}</td>
                  <td>{r.catalog_name ?? "–"}</td>
                  <td>{r.level ?? "–"}</td>
                  <td>{r.action}</td>
                  <td>{r.page ?? "–"}</td>
                  <td className="muted">{r.detail ? JSON.stringify(r.detail) : ""}</td>
                </tr>
              ))}
              {rows && rows.length === 0 && <tr><td colSpan={6} className="muted">No activity yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </main>
    </>
  );
}
