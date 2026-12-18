import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/apiClient";
import { Badge, Button, Card, ErrorText, Table } from "./ui";

type RequestStatus = "pending" | "issued" | "expired" | "used";

interface RecoveryRequest {
  id: string;
  email: string;
  name: string;
  status: RequestStatus;
  expires_at: string;
  created_at: string;
}

/** Super-admin only: issue one-time password reset codes (no email provider).
 *  The plaintext code is revealed exactly once and never stored in the DB. */
export function RecoveryRequests() {
  const [requests, setRequests] = useState<RecoveryRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ code: string; email: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await api.get<{ requests: RecoveryRequest[] }>("/api/admin/password-resets");
    if (res.ok && res.data) setRequests(res.data.requests);
    else setError(res.detail ?? res.error ?? "Could not load recovery requests.");
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function issue(row: RecoveryRequest) {
    setBusy(row.id);
    setError(null);
    setIssued(null);
    const res = await api.post<{ code: string }>(`/api/admin/password-resets/${row.id}/code`, {});
    if (!res.ok) setError(res.detail ?? res.error ?? "Could not issue a code.");
    else setIssued({ code: res.data?.code ?? "", email: row.email });
    setBusy(null);
  }

  return (
    <Card title="Password recovery requests" className="mt-5">
      <p className="mb-3 text-xs text-slate-500">
        Members create requests from the login page. Issue a one-time code (valid 15 minutes) and give it to the
        account owner out of band — the code is shown once and only its hash is stored.
      </p>
      {issued && (
        <div className="mb-4 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm dark:border-emerald-700 dark:bg-emerald-900/20">
          <p className="text-emerald-800 dark:text-emerald-300">
            One-time code for <strong>{issued.email}</strong>:
          </p>
          <code className="mt-1 block break-all font-mono text-base font-semibold text-emerald-900 dark:text-emerald-200">{issued.code}</code>
          <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">Copy it now — it will not be shown again.</p>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      {requests.length === 0 ? (
        <p className="text-sm text-slate-500">No recovery requests yet.</p>
      ) : (
        <Table head={["Email", "Name", "Status", "Requested", "Expires", "Action"]}>
          {requests.map((r) => (
            <tr key={r.id}>
              <td className="text-sm">{r.email}</td>
              <td className="text-sm">{r.name}</td>
              <td>
                <Badge tone={r.status === "issued" ? "green" : r.status === "pending" ? "amber" : "slate"}>{r.status}</Badge>
              </td>
              <td className="text-xs text-slate-500">{r.created_at.replace("T", " ").slice(0, 19)}</td>
              <td className="text-xs text-slate-500">{r.expires_at.replace("T", " ").slice(0, 19)}</td>
              <td>
                <Button variant="secondary" disabled={busy === r.id || r.status === "used"} onClick={() => issue(r)}>
                  {busy === r.id ? "Issuing…" : r.status === "issued" ? "Re-issue" : "Issue code"}
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

export default RecoveryRequests;
