"use client";

// Where the recovery and invite emails land. The link signs the person in; they choose their own password here.
import Link from "next/link";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

export default function ResetPassword() {
  const [ready, setReady] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setReady(data.session !== null));
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (password.length < 8) return setError("Use at least 8 characters.");
    if (password !== again) return setError("The two passwords do not match.");
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return setError(error.message);
    setDone(true);
  }

  return (
    <main className="auth-wrap">
      <div className="auth-card">
        <h1>Choose a password</h1>
        {ready === null && <p className="sub">Checking your link…</p>}
        {ready === false && (
          <p className="sub">This link has expired or was already used. <Link href="/">Back to sign-in</Link>.</p>
        )}
        {ready && !done && (
          <form onSubmit={save}>
            <div>
              <label className="label" htmlFor="pw">New password</label>
              <input id="pw" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            <div>
              <label className="label" htmlFor="pw2">Again</label>
              <input id="pw2" className="input" type="password" value={again} onChange={(e) => setAgain(e.target.value)} required />
            </div>
            <button className="btn primary" type="submit">Save password</button>
            {error && <p role="alert" style={{ margin: 0, color: "var(--danger)" }}>{error}</p>}
          </form>
        )}
        {done && <p className="sub">Password saved. <Link href="/">Continue</Link>.</p>}
      </div>
    </main>
  );
}
