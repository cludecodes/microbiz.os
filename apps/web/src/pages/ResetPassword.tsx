import { useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../lib/apiClient";
import { BackButton } from "../components/BackButton";
import { Button, ErrorText, Input, Logo } from "../components/ui";

export default function ResetPassword() {
  const [searchParams] = useSearchParams();
  const [email, setEmail] = useState(searchParams.get("email") ?? "");
  const [code, setCode] = useState(searchParams.get("code") ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await api.post<{ message: string }>("/api/auth/reset-password", { email, code, password });
    if (!res.ok) setError(res.detail ?? res.error ?? "Could not reset the password.");
    else setMessage(res.data?.message ?? "Password updated.");
    setBusy(false);
  }

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-10 dark:bg-slate-950">
      <div className="mx-auto w-full max-w-md">
        <div className="mb-6 flex items-center gap-3">
          <BackButton fallback="/login" />
          <Logo className="text-slate-900 dark:text-white" />
        </div>
        <h1 className="text-2xl font-semibold text-slate-900 dark:text-white">Choose a new password</h1>
        <p className="mt-1 text-sm text-slate-500">Use the one-time code issued by your super admin (valid 15 minutes).</p>

        <form onSubmit={onSubmit} className="card mt-6 space-y-4">
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Email</span>
            <Input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Recovery code</span>
            <Input required value={code} onChange={(e) => setCode(e.target.value.trim())} placeholder="MBR-XXXXXXXXXXXX" />
          </label>
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">New password</span>
            <Input type="password" required minLength={10} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <span className="mt-1 block text-xs text-slate-400">At least 10 characters</span>
          </label>
          <ErrorText>{error}</ErrorText>
          {message && <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300">{message}</p>}
          <Button type="submit" disabled={busy} className="w-full">{busy ? "Updating…" : "Set new password"}</Button>
          <p className="text-center text-sm text-slate-500">
            <Link className="font-medium text-brand-600 dark:text-brand-400" to="/login">Back to login</Link>
          </p>
        </form>
      </div>
    </div>
  );
}
