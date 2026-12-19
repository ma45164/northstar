"use client";

import { useState } from "react";

export default function LogoutButton() {
  const [error, setError] = useState("");

  async function logout() {
    setError("");
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) {
        const result: { error?: string } = await response.json();
        setError(result.error || "Sign-out failed.");
        return;
      }
      window.location.replace("/");
    } catch {
      setError("Sign-out is unavailable. Try again.");
    }
  }

  return (
    <span className="logout-control">
      <button className="button button-quiet" onClick={logout} type="button">Sign out</button>
      {error ? <span className="logout-error" role="alert">{error}</span> : null}
    </span>
  );
}
