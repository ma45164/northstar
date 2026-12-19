"use client";

import { FormEvent, useEffect, useState } from "react";

function isLocalhost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function isPrivateIPv4Address(hostname: string): boolean {
  const octets = hostname.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  return octets[0] === 10 ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168);
}

function hasTrustedLoginConnection(): boolean {
  return isLocalhost(window.location.hostname) ||
    (window.location.protocol === "https:" && window.isSecureContext);
}

export default function LoginForm({ setupMessage }: { setupMessage?: string }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [wifiHint, setWifiHint] = useState("");
  const [connectionWarning, setConnectionWarning] = useState("");

  useEffect(() => {
    if (isPrivateIPv4Address(window.location.hostname)) {
      setWifiHint("On a phone, connect to the same Wi-Fi as the POS computer. 4G/5G cannot reach this private address.");
    }
    if (!hasTrustedLoginConnection()) {
      setConnectionWarning("Chrome does not trust this HTTPS connection. Install the POS LAN certificate as a CA certificate, then reopen the HTTPS address. Do not bypass certificate warnings.");
    }
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!hasTrustedLoginConnection()) {
      setError("Sign-in is blocked because this connection is not trusted. Install the POS LAN certificate and reopen the HTTPS address.");
      return;
    }
    setPending(true);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ username, password }),
      });
      const result: { error?: string } = await response.json();
      if (!response.ok) {
        setError(result.error || "Sign-in failed.");
        return;
      }
      const sessionResponse = await fetch("/api/auth/me", {
        cache: "no-store",
        credentials: "same-origin",
      });
      const sessionResult: { user?: unknown } = await sessionResponse.json();
      if (!sessionResponse.ok || !sessionResult.user) {
        setError("Sign-in was accepted, but this phone did not keep the session. Check that the certificate is trusted and cookies are allowed for this site, then try again.");
        return;
      }
      window.location.replace("/");
    } catch {
      setError("Sign-in is unavailable. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="login-title">
        <div className="brand-mark" aria-hidden="true">N</div>
        <p className="eyebrow">Northstar point of sale</p>
        <h1 id="login-title">Sign in to your workspace</h1>
        <p className="muted-copy">
          Reports and store data are available according to your assigned role.
        </p>
        {setupMessage ? (
          <div className="notice notice-error" role="status">{setupMessage}</div>
        ) : null}
        {wifiHint ? <p className="muted-copy" role="status">{wifiHint}</p> : null}
        {connectionWarning ? (
          <div className="notice notice-error" role="alert">{connectionWarning}</div>
        ) : null}
        <form
          className="auth-form"
          action="/api/auth/login"
          method="post"
          onSubmit={submit}
        >
          <label>
            Username
            <input
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              type="text"
              required
              maxLength={254}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <div className="auth-password-field-group">
            <label htmlFor="login-password">Password</label>
            <div className="auth-password-field">
              <input
                id="login-password"
                name="password"
                autoComplete="current-password"
                type={showPassword ? "text" : "password"}
                required
                minLength={5}
                maxLength={200}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button
                className="auth-password-toggle"
                type="button"
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                aria-controls="login-password"
                onClick={() => setShowPassword((visible) => !visible)}
              >
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  {showPassword ? (
                    <>
                      <path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                      <path d="M9.9 5.2A10.7 10.7 0 0 1 12 5c5.1 0 8.5 4.1 9.5 7-.4 1.1-1.1 2.2-2 3.2M6.2 6.2C3.9 7.6 2.7 9.6 2.5 12c.5 1.4 1.5 2.8 2.8 3.8 1.7 1.4 4 2.2 6.7 2.2 1 0 1.9-.1 2.7-.4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </>
                  ) : (
                    <>
                      <path d="M2.5 12s3.2-7 9.5-7 9.5 7 9.5 7-3.2 7-9.5 7-9.5-7-9.5-7Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
                      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="2" />
                    </>
                  )}
                </svg>
              </button>
            </div>
          </div>
          {error ? <p className="form-error" role="alert">{error}</p> : null}
          <button className="button button-primary button-wide" disabled={pending || !!setupMessage}>
            {pending ? "Signing in..." : "Sign in"}
          </button>
        </form>
        <p className="auth-footnote">Contact your Owner or Admin if you need an account.</p>
      </section>
    </main>
  );
}
