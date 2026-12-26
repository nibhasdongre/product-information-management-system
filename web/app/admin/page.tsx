"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { rpc, STATE_LABEL, useMe } from "@/lib/auth";

type Row = {
  catalog_id: number; catalog_name: string; brand_name: string; page_count: number; ready: boolean;
  uploader: string | null; state: string; level_1_by: string | null; level_1_at: string | null;
  level_2_by: string | null; level_2_at: string | null; reviewer_2_id: string | null;
  assigned_to: string | null; assigned_to_id: string | null; review2_pending: boolean;
};
type Dashboard = {
  counts: { extraction_completed: number; review1_pending: number; review2_pending: number; review2_completed: number };
  documents: Row[];
};
type Account = { user_id: string; email: string; role: string; active: boolean };

export default function AdminDashboard() {
  const auth = useMe(true);
  const [data, setData] = useState<Dashboard | null>(null);
  const [people, setPeople] = useState<Account[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<number | null>(null);

  useEffect(() => {
    if (auth.status !== "ready") return;
    rpc<Dashboard>("admin_dashboard").then(setData).catch((e: Error) => setError(e.message));
    rpc<Account[]>("admin_list_users").then(setPeople).catch(() => undefined);
  }, [auth.status]);

  async function reload() {
    setData(await rpc<Dashboard>("admin_dashboard"));
  }

  async function assign(cid: number, uid: string) {
    setBusy(cid);
    setError("");
    try {
      await rpc("admin_assign_level2", { cid, uid });
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (auth.status === "loading") return <main className="empty">Loading…</main>;
  if (auth.status === "signed_out")
    return <main className="empty">Please <Link href="/">sign in</Link> first.</main>;
  if (auth.status === "denied") return <main className="empty">{auth.message}</main>;

  // Only active people can take Level 2; the database checks the rest.
  const assignable = people.filter((p) => p.active);

  return (
    <>
      <header className="topbar">
        <h1>Catalogue review</h1>
        <span className="muted" style={{ marginLeft: 8 }}>Admin</span>
        <span className="spacer" />
        <Link className="btn small" href="/">All catalogues</Link>
        <Link className="btn small" href="/admin/staff">Staff</Link>
        <span className="muted">{auth.me.email}</span>
        <span className="badge">{auth.me.role}</span>
      </header>
      <main className="page">
        {error && <p className="alert" role="alert">{error}</p>}
        <div className="grid" style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))", marginBottom: 12 }}>
          <Count label="Extraction completed" value={data?.counts.extraction_completed} />
          <Count label="Review 1 pending" value={data?.counts.review1_pending} />
          <Count label="Review 2 pending" value={data?.counts.review2_pending} />
          <Count label="Review 2 completed" value={data?.counts.review2_completed} />
        </div>
        <div className="card">
          <table className="table">
            <thead>
              <tr><th>Catalogue</th><th>Uploaded by</th><th>State</th><th>Review 1</th><th>Review 2</th><th /></tr>
            </thead>
            <tbody>
              {data?.documents.map((d) => {
                const st = STATE_LABEL[d.state] ?? { label: d.state, tone: "" };
                return (
                  <tr key={d.catalog_id}>
                    <td><b>{d.catalog_name}</b><div className="muted">{d.brand_name} · {d.page_count} pages</div></td>
                    <td>{d.uploader ?? "–"}</td>
                    <td><span className={`badge ${st.tone}`}>{st.label}</span></td>
                    <td>{d.level_1_by ?? "–"}</td>
                    <td>
                      {d.level_2_by ?? (d.assigned_to ? `Assigned to ${d.assigned_to}` : "–")}
                    </td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      {d.review2_pending && (
                        <AssignControl
                          key={`${d.catalog_id}-${d.assigned_to_id ?? ""}`}
                          label={d.assigned_to ? "Reassign Review 2" : "Assign Review 2"}
                          people={assignable}
                          busy={busy === d.catalog_id}
                          onAssign={(uid) => assign(d.catalog_id, uid)}
                        />
                      )}
                      {d.assigned_to_id && d.level_2_at === null && d.ready && (
                        <Link className="btn primary small" style={{ marginLeft: 6 }} href={`/review/${d.catalog_id}`}>
                          {d.reviewer_2_id ? "Resume" : "Start"} Review 2
                        </Link>
                      )}
                      <Link className="btn small" style={{ marginLeft: 6 }} href={`/admin/documents/${d.catalog_id}`}>Details</Link>
                    </td>
                  </tr>
                );
              })}
              {data && data.documents.length === 0 && (
                <tr><td colSpan={6} className="muted" style={{ textAlign: "center", padding: 24 }}>No catalogues yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </main>
    </>
  );
}

function AssignControl({
  label, people, busy, onAssign,
}: {
  label: string; people: Account[]; busy: boolean; onAssign: (uid: string) => void;
}) {
  const [who, setWho] = useState("");
  return (
    <span>
      <select className="input" style={{ width: 180, display: "inline-block" }} value={who} onChange={(e) => setWho(e.target.value)} aria-label="Level 2 reviewer">
        <option value="">Choose a person</option>
        {people.map((p) => <option key={p.user_id} value={p.user_id}>{p.email} ({p.role})</option>)}
      </select>{" "}
      <button className="btn small" disabled={!who || busy} onClick={() => onAssign(who)}>{label}</button>
    </span>
  );
}

function Count({ label, value }: { label: string; value?: number }) {
  return (
    <div className="card" style={{ padding: 16 }}>
      <div className="muted">{label}</div>
      <div style={{ fontSize: 28, fontWeight: 600 }}>{value ?? "–"}</div>
    </div>
  );
}
