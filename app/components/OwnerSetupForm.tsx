"use client";

import { FormEvent, useState } from "react";

export default function OwnerSetupForm() {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setPending(true);
    try {
      const response = await fetch("/api/auth/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ fullName, email, password, confirmPassword }),
      });
      const result: { error?: string } = await response.json();
      if (!response.ok) {
        setError(result.error || "Owner setup failed.");
        return;
      }
      window.location.replace("/");
    } catch {
      setError("Owner setup is unavailable. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="owner-setup-title">
        <div className="brand-mark" aria-hidden="true">N</div>
        <p className="eyebrow">Northstar point of sale</p>
        <h1 id="owner-setup-title">Set up your Owner account</h1>
        <p className="muted-copy">
          Create the first account for this database, or recreate it after a global reset. You will be signed in after setup.
        </p>
        <form className="auth-form" onSubmit={submit}>
          <label>
            Full name
            <input
              name="fullName"
              autoComplete="name"
              type="text"
              required
              maxLength={120}
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
            />
          </label>
          <label>
            Email address
            <input
              name="email"
              autoComplete="email"
              type="email"
              required
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <label>
            Password
            <input
              name="password"
              autoComplete="new-password"
              type="password"
              required
              minLength={12}
              maxLength={200}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <label>
            Confirm password
            <input
              name="confirmPassword"
              autoComplete="new-password"
              type="password"
              required
              minLength={12}
              maxLength={200}
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
          </label>
          {error ? <p className="form-error" role="alert">{error}</p> : null}
          <button className="button button-primary button-wide" disabled={pending}>
            {pending ? "Setting up..." : "Create Owner account"}
          </button>
        </form>
        <p className="auth-footnote">
          This setup is available before the first account is created, or after an Owner resets the database.
        </p>
      </section>
    </main>
  );
}
