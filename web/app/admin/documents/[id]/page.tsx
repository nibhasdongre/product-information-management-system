"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ago, rpc, STATE_LABEL, useMe } from "@/lib/auth";

type Who = { user_id: string; email: string };
type Level = { reviewer_id: string; reviewer: string; action: string; started_at: string; finished_at: string | null } | null;
type Share = { user_id: string; email: string; permission: string; granted_by: string | null; granted_at: string };
type Event = { at: string; by: string; level: number | null; action: string; detail: Record<string, unknown> | null };
type Detail = {
  catalog_id: number; catalog_name: string; brand_name: string; page_count: number; ready: boolean; state: string;
  uploader: Who | null; level_1: Level; level_2: Level; level_2_assigned_to: Who | null;
  shares: Share[]; history: Event[];
};
type Account = { user_id: string; email: string; role: string; active: boolean };

export default function DocumentDetail() {
  const cid = Number(useParams<{ id: string }>().id);
  const auth = useMe(true);
  const router = useRouter();
  const [doc, setDoc] = useState<Detail | null>(null);
  const [people, setPeople] = useState<Account[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [who, setWho] = useState("");
  const [perm, setPerm] = useState("view");
  const [confirmName, setConfirmName] = useState("");
  const [deleting, setDeleting] = useState(false);

  async function load() {
    setDoc(await rpc<Detail>("admin_document_detail", { cid }));
  }

  useEffect(() => {
    if (auth.status !== "ready") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load().catch((e: Error) => setError(e.message));
    rpc<Account[]>("admin_list_users").then(setPeople).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.status, cid]);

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

  async function remove() {
    setDeleting(true);
    setError("");
    try {
      await rpc("admin_delete_document", { cid });
      router.replace("/admin");
    } catch (e) {
      setError((e as Error).message);
      setDeleting(false);
    }
  }

  if (auth.status === "loading") return <main className="empty">Loading…</main>;
  if (auth.status === "signed_out") return <main className="empty">Please <Link href="/">sign in</Link> first.</main>;
  if (auth.status === "denied") return <main className="empty">{auth.message}</main>;

  const st = doc ? STATE_LABEL[doc.state] ?? { label: doc.state, tone: "" } : null;
  const shared = new Set(doc?.shares.map((s) => s.user_id));

  return (
    <>
      <header className="topbar">
        <h1>Catalogue review</h1>
        <span className="muted" style={{ marginLeft: 8 }}>Document</span>
        <span className="spacer" />
        <Link className="btn small" href="/admin">Back to dashboard</Link>
        <span className="muted">{auth.me.email}</span>
        <span className="badge">{auth.me.role}</span>
      </header>
      <main className="page">
        {error && <p className="alert" role="alert">{error}</p>}
        {notice && <p role="status" className="muted">{notice}</p>}
        {!doc ? <p className="muted">Loading…</p> : (
          <>
            <div className="card" style={{ padding: 16, marginBottom: 12 }}>
              <h2 style={{ margin: "0 0 4px" }}>{doc.catalog_name}</h2>
              <div className="muted">{doc.brand_name} · {doc.page_count} pages · <span className={`badge ${st?.tone}`}>{st?.label}</span></div>
              <p style={{ marginBottom: 0 }}>Uploaded by <b>{doc.uploader?.email ?? "–"}</b></p>
            </div>

            <div className="card" style={{ padding: 16, marginBottom: 12 }}>
              <h3 style={{ marginTop: 0 }}>Reviewers</h3>
              <table className="table">
                <thead><tr><th>Level</th><th>Reviewer</th><th>Started</th><th>Finished</th></tr></thead>
                <tbody>
                  <tr>
                    <td>Review 1</td><td>{doc.level_1?.reviewer ?? "–"}</td>
                    <td>{ago(doc.level_1?.started_at ?? null)}</td><td>{ago(doc.level_1?.finished_at ?? null)}</td>
                  </tr>
                  <tr>
                    <td>Review 2{doc.level_2_assigned_to ? ` (assigned to ${doc.level_2_assigned_to.email})` : ""}</td>
                    <td>{doc.level_2?.reviewer ?? "–"}</td>
                    <td>{ago(doc.level_2?.started_at ?? null)}</td><td>{ago(doc.level_2?.finished_at ?? null)}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="card" style={{ padding: 16, marginBottom: 12 }}>
              <h3 style={{ marginTop: 0 }}>Shared with</h3>
              <table className="table">
                <thead><tr><th>Person</th><th>Permission</th><th>Shared by</th><th>When</th><th /></tr></thead>
                <tbody>
                  {doc.shares.map((s) => (
                    <tr key={s.user_id}>
                      <td>{s.email}</td><td>{s.permission}</td><td>{s.granted_by ?? "–"}</td><td>{ago(s.granted_at)}</td>
                      <td style={{ textAlign: "right" }}>
                        <button className="btn small" onClick={() => run(() => rpc("admin_unshare_document", { cid, uid: s.user_id }), `Removed ${s.email}.`)}>
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                  {doc.shares.length === 0 && <tr><td colSpan={5} className="muted">Not shared with anyone.</td></tr>}
                </tbody>
              </table>
              <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                <select className="input" style={{ width: 280 }} value={who} onChange={(e) => setWho(e.target.value)} aria-label="Person to share with">
                  <option value="">Choose a person</option>
                  {people.filter((p) => p.active && !shared.has(p.user_id)).map((p) => (
                    <option key={p.user_id} value={p.user_id}>{p.email} ({p.role})</option>
                  ))}
                </select>
                <select className="input" style={{ width: 140 }} value={perm} onChange={(e) => setPerm(e.target.value)} aria-label="Permission">
                  <option value="view">View</option>
                  <option value="review">Review</option>
                </select>
                <button className="btn primary small" disabled={!who}
                  onClick={() => run(() => rpc("admin_share_document", { cid, uid: who, perm }), "Shared.").then(() => setWho(""))}>
                  Add share
                </button>
              </div>
            </div>

            <div className="card" style={{ padding: 16, marginBottom: 12 }}>
              <h3 style={{ marginTop: 0 }}>History</h3>
              <table className="table">
                <thead><tr><th>When</th><th>By</th><th>Level</th><th>Action</th><th>Detail</th></tr></thead>
                <tbody>
                  {doc.history.map((e, i) => (
                    <tr key={i}>
                      <td>{ago(e.at)}</td><td>{e.by}</td><td>{e.level ?? "–"}</td><td>{e.action}</td>
                      <td className="muted">{e.detail ? JSON.stringify(e.detail) : ""}</td>
                    </tr>
                  ))}
                  {doc.history.length === 0 && <tr><td colSpan={5} className="muted">Nothing yet.</td></tr>}
                </tbody>
              </table>
            </div>

            <div className="card" style={{ padding: 16, borderColor: "var(--danger)" }}>
              <h3 style={{ marginTop: 0 }}>Delete this document</h3>
              <p className="muted" style={{ marginTop: 0 }}>
                This removes the document, its extracted products, its reviews and its shares for good.
                The audit log keeps a record of the deletion. Type the document name to confirm.
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input className="input" style={{ width: 280 }} placeholder={doc.catalog_name} value={confirmName}
                  onChange={(e) => setConfirmName(e.target.value)} aria-label="Type the document name to confirm" />
                <button className="btn small" disabled={confirmName !== doc.catalog_name || deleting} onClick={remove}>
                  Delete document
                </button>
              </div>
            </div>
          </>
        )}
      </main>
    </>
  );
}
