import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/apiClient";
import { BackButton } from "../components/BackButton";
import { Button, ErrorText, Input, Logo } from "../components/ui";

export default function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await api.post<{ message: string }>("/api/auth/forgot-password", { email });
    if (!res.ok) setError(res.detail ?? res.error ?? "Could not create a recovery request.");
    else setMessage(res.data?.message ?? "Recovery request created.");
    setBusy(false);
  }

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-10 dark:bg-slate-950">
      <div className="mx-auto w-full max-w-md">
        <div className="mb-6 flex items-center gap-3">
          <BackButton fallback="/login" />
          <Logo className="text-slate-900 dark:text-white" />
        </div>
        <h1 className="text-2xl font-semibold text-slate-900 dark:text-white">Reset your password</h1>
        <p className="mt-1 text-sm text-slate-500">Enter your account email to create a one-time recovery request.</p>

        <form onSubmit={onSubmit} className="card mt-6 space-y-4">
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Email</span>
            <Input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@business.com" />
          </label>
          <ErrorText>{error}</ErrorText>
          {message && <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300">{message}</p>}
          <Button type="submit" disabled={busy} className="w-full">{busy ? "Submitting…" : "Request recovery code"}</Button>
          <p className="text-center text-sm text-slate-500">
            Already have a code?{" "}
            <Link className="font-medium text-brand-600 dark:text-brand-400" to="/reset-password">Enter it here</Link>
            <br />
            <Link className="font-medium text-brand-600 dark:text-brand-400" to="/login">Back to login</Link>
          </p>
        </form>
      </div>
    </div>
  );
}
