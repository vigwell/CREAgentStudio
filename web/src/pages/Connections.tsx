import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, X } from "lucide-react";
import { api, type AuthType, type Connection, type StudioUser } from "../api/client";
import { ErrorNote } from "../components/ErrorNote";
import { useQuery } from "../api/query";
import { TableSkeleton } from "../ui/Skeleton";
import { Field } from "../ui/Field";
import { StatusPill } from "../ui/StatusPill";

type Form = {
  id: string | null;
  name: string;
  baseUrl: string;
  authType: AuthType;
  authName: string;
  authIn: "header" | "query";
  username: string;
  /** Write-only: empty on edit = keep the stored credential. */
  secret: string;
  hasSecret: boolean;
  headers: { key: string; value: string }[];
  timeoutSec: number;
  retries: number;
  status: "active" | "disabled";
};

const EMPTY: Form = { id: null, name: "", baseUrl: "https://", authType: "none", authName: "", authIn: "header", username: "", secret: "", hasSecret: false, headers: [], timeoutSec: 10, retries: 1, status: "active" };

/** The demo clinic API that comes with Studio (made-up data, demo key). */
export function demoConnection(origin: string): Form {
  return { ...EMPTY, name: "Demo clinic API", baseUrl: `${origin}/api`, authType: "api_key", authName: "X-Api-Key", authIn: "header", secret: "demo-key" };
}

export function connectionBody(f: Form) {
  return {
    name: f.name.trim(),
    baseUrl: f.baseUrl.trim(),
    authType: f.authType,
    authName: f.authType === "api_key" ? f.authName.trim() : null,
    authIn: f.authIn,
    username: f.authType === "basic" ? f.username.trim() : null,
    // Sent only when typed: editing without it keeps the stored one.
    ...(f.secret ? { secret: f.secret } : {}),
    headers: Object.fromEntries(f.headers.filter((h) => h.key.trim()).map((h) => [h.key.trim(), h.value])),
    timeoutMs: Math.round(f.timeoutSec * 1000),
    retries: f.retries,
    status: f.status,
  };
}

export function Connections({ user }: { user: StudioUser }) {
  const { t } = useTranslation();
  const q = useQuery<{ connections: Connection[] }>("/connections");
  const list = q.data?.connections ?? null;
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const isAdmin = user.role === "admin";

  const edit = (c: Connection) =>
    setForm({
      id: c.id,
      name: c.name,
      baseUrl: c.baseUrl,
      authType: c.authType,
      authName: c.authName ?? "",
      authIn: c.authIn,
      username: c.username ?? "",
      secret: "",
      hasSecret: c.hasSecret,
      headers: Object.entries(c.headers).map(([key, value]) => ({ key, value })),
      timeoutSec: c.timeoutMs / 1000,
      retries: c.retries,
      status: c.status,
    });

  const save = async () => {
    if (!form) return;
    setBusy(true);
    setError(null);
    try {
      await api(form.id ? `/connections/${form.id}` : "/connections", { method: form.id ? "PUT" : "POST", body: connectionBody(form) });
      setForm(null);
      await q.refetch();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const set = (patch: Partial<Form>) => form && setForm({ ...form, ...patch });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <div>
          <h1 className="page-title">{t("connections.title")}</h1>
          <p className="page-intro">{t("connections.intro")}</p>
        </div>
        {isAdmin && !form && (
          <div className="flex flex-wrap gap-2 self-start sm:ms-auto">
            {list && !list.some((c) => c.name === "Demo clinic API") && (
              <button className="btn" onClick={() => setForm(demoConnection(window.location.origin))}>
                {t("connections.addDemo")}
              </button>
            )}
            <button className="btn btn-primary" onClick={() => setForm({ ...EMPTY })}>
              <Plus size={16} />
              {t("connections.new")}
            </button>
          </div>
        )}
      </div>
      {!isAdmin && <p className="text-sm text-ink-subtle">{t("connections.adminsOnly")}</p>}
      <ErrorNote error={error ?? q.error} />

      {form && (
        <div className="card field-grid md:grid-cols-2">
          <Field label={t("connections.name")}>
            <input className="input" value={form.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label={t("connections.baseUrl")} hint={t("connections.baseUrlHint")}>
            <input className="input font-mono text-sm" dir="ltr" value={form.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} />
          </Field>
          <Field label={t("connections.authType")}>
            <select className="input" value={form.authType} onChange={(e) => set({ authType: e.target.value as AuthType })}>
              {(["none", "api_key", "bearer", "basic"] as const).map((a) => (
                <option key={a} value={a}>
                  {t(`connections.auth.${a}`)}
                </option>
              ))}
            </select>
          </Field>
          {form.authType === "api_key" && (
            <div className="grid grid-cols-[1fr_8rem] gap-2">
              <Field label={t("connections.authName")}>
                <input className="input font-mono text-sm" dir="ltr" value={form.authName} onChange={(e) => set({ authName: e.target.value })} placeholder="X-Api-Key" />
              </Field>
              <Field label={t("connections.authIn")}>
                <select className="input" value={form.authIn} onChange={(e) => set({ authIn: e.target.value as "header" | "query" })}>
                  <option value="header">{t("connections.inHeader")}</option>
                  <option value="query">{t("connections.inQuery")}</option>
                </select>
              </Field>
            </div>
          )}
          {form.authType === "basic" && (
            <Field label={t("connections.username")}>
              <input className="input" autoComplete="off" value={form.username} onChange={(e) => set({ username: e.target.value })} />
            </Field>
          )}
          {form.authType !== "none" && (
            <Field label={t("connections.secret")} hint={form.hasSecret ? t("connections.secretKeep") : t("connections.secretHint")}>
              <input className="input" type="password" autoComplete="new-password" value={form.secret} onChange={(e) => set({ secret: e.target.value })} placeholder={form.hasSecret ? "••••••••" : ""} />
            </Field>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Field label={t("connections.timeout")}>
              <input className="input" type="number" min={1} max={30} value={form.timeoutSec} onChange={(e) => set({ timeoutSec: Number(e.target.value) })} />
            </Field>
            <Field label={t("connections.retries")}>
              <input className="input" type="number" min={0} max={3} value={form.retries} onChange={(e) => set({ retries: Number(e.target.value) })} />
            </Field>
          </div>
          {form.id && (
            <Field label={t("connections.statusLabel")}>
              <select className="input" value={form.status} onChange={(e) => set({ status: e.target.value as "active" | "disabled" })}>
                <option value="active">{t("connections.status.active")}</option>
                <option value="disabled">{t("connections.status.disabled")}</option>
              </select>
            </Field>
          )}
          <div className="space-y-2 md:col-span-2">
            <span className="label">{t("connections.headers")}</span>
            <p className="hint">{t("connections.headersHint")}</p>
            {form.headers.map((h, i) => (
              <div key={i} className="flex items-center gap-2">
                <input className="input font-mono text-sm" dir="ltr" aria-label={t("connections.headerName")} placeholder={t("connections.headerName")} value={h.key} onChange={(e) => set({ headers: form.headers.map((x, k) => (k === i ? { ...x, key: e.target.value } : x)) })} />
                <input className="input" dir="ltr" aria-label={t("connections.headerValue")} placeholder={t("connections.headerValue")} value={h.value} onChange={(e) => set({ headers: form.headers.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)) })} />
                <button type="button" className="icon-btn shrink-0" aria-label={t("http.remove")} onClick={() => set({ headers: form.headers.filter((_, k) => k !== i) })}>
                  <X size={16} />
                </button>
              </div>
            ))}
            <button type="button" className="btn btn-ghost h-9 px-2 text-sm" onClick={() => set({ headers: [...form.headers, { key: "", value: "" }] })}>
              <Plus size={16} /> {t("connections.addHeader")}
            </button>
          </div>
          <div className="flex gap-2 md:col-span-2">
            <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>
              {t("connections.save")}
            </button>
            <button className="btn" onClick={() => setForm(null)}>
              {t("agents.cancel")}
            </button>
          </div>
        </div>
      )}

      {list === null && !q.error && <TableSkeleton cols={4} />}
      {list && list.length === 0 && !form && <p className="text-ink-subtle">{t("connections.empty")}</p>}
      {list && list.length > 0 && (
        <div className="card overflow-x-auto p-0">
          <table className="table">
            <thead>
              <tr>
                <th>{t("connections.name")}</th>
                <th>{t("connections.baseUrl")}</th>
                <th>{t("connections.authType")}</th>
                <th>{t("connections.statusLabel")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id}>
                  <td className="font-medium text-ink">{c.name}</td>
                  <td className="font-mono text-sm" dir="ltr">
                    {c.baseUrl}
                  </td>
                  <td>
                    {t(`connections.auth.${c.authType}`)}
                    {c.authType !== "none" && <div className="text-caption text-ink-subtle">{c.hasSecret ? t("connections.secretStored") : t("connections.secretMissing")}</div>}
                  </td>
                  <td>
                    <StatusPill tone={c.status === "active" ? "success" : "neutral"}>{t(`connections.status.${c.status}`)}</StatusPill>
                  </td>
                  <td className="text-end">
                    {isAdmin && (
                      <button className="btn btn-sm" onClick={() => edit(c)}>
                        {t("connections.edit")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
