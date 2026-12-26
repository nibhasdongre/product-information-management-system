"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { rpc, STATE_LABEL, useMe } from "@/lib/auth";

type Row = {
  catalog_id: number; catalog_name: string; brand_name: string; page_count: number; ready: boolean;
  state: string; level_1_by: string | null; level_1_at: string | null; level_2_by: string | null;
  level_2_at: string | null; action: string | null; level: number | null; blocked_reason: string | null;
};
type Dashboard = {
  counts: { extraction_completed: number; review1_pending: number; review1_completed: number };
  documents: Row[];
};

const VERB: Record<string, string> = { resume: "Resume", claim: "Start", takeover: "Take over" };

export default function StaffDashboard() {
  const auth = useMe();
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (auth.status !== "ready") return;
    rpc<Dashboard>("rv_staff_dashboard").then(setData).catch((e: Error) => setError(e.message));
  }, [auth.status]);

  if (auth.status === "loading") return <main className="empty">Loading…</main>;
  if (auth.status === "signed_out")
    return <main className="empty">Please <Link href="/">sign in</Link> first.</main>;
  if (auth.status === "denied") return <main className="empty">{auth.message}</main>;

  return (
    <>
      <header className="topbar">
        <h1>Catalogue review</h1>
        <span className="muted" style={{ marginLeft: 8 }}>My uploads</span>
        <span className="spacer" />
        <Link className="btn small" href="/">All catalogues</Link>
        <span className="muted">{auth.me.email}</span>
        <span className="badge">{auth.me.role}</span>
      </header>
      <main className="page">
        {error && <p className="alert" role="alert">{error}</p>}
        <div className="grid" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))", marginBottom: 12 }}>
          <Count label="Extraction completed" value={data?.counts.extraction_completed} />
          <Count label="Review 1 pending" value={data?.counts.review1_pending} />
          <Count label="Review 1 completed" value={data?.counts.review1_completed} />
        </div>
        <div className="card">
          <table className="table">
            <thead>
              <tr><th>Catalogue</th><th>Brand</th><th>Pages</th><th>State</th><th>Review 1</th><th /></tr>
            </thead>
            <tbody>
              {data?.documents.map((d) => {
                const st = STATE_LABEL[d.state] ?? { label: d.state, tone: "" };
                const pending1 = d.ready && d.level_1_at === null;
                return (
                  <tr key={d.catalog_id}>
                    <td><b>{d.catalog_name}</b></td>
                    <td>{d.brand_name}</td>
                    <td>{d.page_count}</td>
                    <td><span className={`badge ${st.tone}`}>{st.label}</span></td>
                    <td>{d.level_1_by ?? "–"}</td>
                    <td style={{ textAlign: "right" }}>
                      {pending1 && d.action && d.action !== "blocked" && d.level === 1 ? (
                        <Link className="btn primary small" href={`/review/${d.catalog_id}`}>
                          {VERB[d.action]} Review 1
                        </Link>
                      ) : pending1 ? (
                        <span className="muted">{d.blocked_reason}</span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
              {data && data.documents.length === 0 && (
                <tr><td colSpan={6} className="muted" style={{ textAlign: "center", padding: 24 }}>You have not uploaded any catalogues yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </main>
    </>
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
