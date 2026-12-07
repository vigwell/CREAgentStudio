import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Plus, X } from "lucide-react";
import type { BlockDef, Connection, GraphNode, HttpConfig, HttpOutputType, HttpParam, HttpResponseField } from "../api/client";
import { Field } from "../ui/Field";
import { emptyHttp, outputsOf } from "./graph";

const TYPES: HttpOutputType[] = ["string", "number", "boolean", "date", "list", "record"];

type Props = {
  http: HttpConfig | null | undefined;
  upstream: GraphNode[];
  defs: Map<string, BlockDef>;
  connections: Connection[];
  onChange: (http: HttpConfig) => void;
};

/** API call block: connection, request fields from earlier steps, response fields as typed outputs. */
export function HttpEditor({ http, upstream, defs, connections, onChange }: Props) {
  const { t } = useTranslation();
  const cfg = http ?? emptyHttp();
  const set = (patch: Partial<HttpConfig>) => onChange({ ...cfg, ...patch });
  const active = connections.filter((c) => c.status === "active" || c.id === cfg.connectionId);

  const paramList = (which: "query" | "body") => {
    const list = cfg[which];
    const update = (i: number, patch: Partial<HttpParam>) => set({ [which]: list.map((p, k) => (k === i ? { ...p, ...patch } : p)) } as Partial<HttpConfig>);
    return (
      <div className="space-y-2">
        <span className="label">{t(which === "query" ? "http.query" : "http.body")}</span>
        {list.map((p, i) => {
          const src = upstream.find((n) => n.id === p.nodeId);
          return (
            <div key={i} className="space-y-1.5 rounded-control border border-line p-2">
              <div className="flex items-center gap-1.5">
                <input className="input" aria-label={t("http.fieldName")} placeholder={t("http.fieldName")} value={p.name} onChange={(e) => update(i, { name: e.target.value })} />
                <button type="button" className="icon-btn shrink-0" aria-label={t("http.remove")} title={t("http.remove")} onClick={() => set({ [which]: list.filter((_, k) => k !== i) } as Partial<HttpConfig>)}>
                  <X size={16} />
                </button>
              </div>
              <select className="input" aria-label={t("http.source")} value={p.source} onChange={(e) => update(i, { source: e.target.value as HttpParam["source"], field: undefined, nodeId: undefined, value: undefined })}>
                <option value="input">{t("http.sourceInput")}</option>
                <option value="node">{t("http.sourceNode")}</option>
                <option value="value">{t("http.sourceValue")}</option>
              </select>
              {p.source === "input" && (
                <input className="input" aria-label={t("http.inputName")} placeholder={t("http.inputName")} value={p.field ?? ""} onChange={(e) => update(i, { field: e.target.value })} />
              )}
              {p.source === "value" && <input className="input" aria-label={t("http.fixedValue")} placeholder={t("http.fixedValue")} value={p.value ?? ""} onChange={(e) => update(i, { value: e.target.value })} />}
              {p.source === "node" && (
                <>
                  <select className="input" aria-label={t("editor.source")} value={p.nodeId ?? ""} onChange={(e) => update(i, { nodeId: e.target.value || undefined, field: undefined })}>
                    <option value="">{t("editor.none")}</option>
                    {upstream.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.label}
                      </option>
                    ))}
                  </select>
                  {src && (
                    <select className="input" aria-label={t("editor.field")} value={p.field ?? ""} onChange={(e) => update(i, { field: e.target.value || undefined })}>
                      <option value="">{t("editor.none")}</option>
                      {outputsOf(src, defs).map((o) => (
                        <option key={o.name} value={o.name}>
                          {t(`fields.${o.name}`, { defaultValue: o.name })}
                        </option>
                      ))}
                    </select>
                  )}
                </>
              )}
              <label className="flex items-center gap-2 text-xs text-ink-muted">
                <input type="checkbox" checked={!!p.sensitive} onChange={(e) => update(i, { sensitive: e.target.checked })} />
                {t("http.sensitive")}
              </label>
            </div>
          );
        })}
        <button type="button" className="btn btn-ghost h-9 px-2 text-sm" onClick={() => set({ [which]: [...list, { name: "", source: "input" }] } as Partial<HttpConfig>)}>
          <Plus size={16} /> {t("http.addField")}
        </button>
      </div>
    );
  };

  const response = cfg.response;
  const updateOut = (i: number, patch: Partial<HttpResponseField>) => set({ response: response.map((r, k) => (k === i ? { ...r, ...patch } : r)) });

  return (
    <div className="space-y-4">
      <Field label={t("http.connection")} hint={connections.length ? null : t("http.noConnections")}>
        <select className="input" value={cfg.connectionId ?? ""} onChange={(e) => set({ connectionId: e.target.value || null })}>
          <option value="">{t("editor.none")}</option>
          {active.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.status !== "active" ? ` (${t("connections.status.disabled")})` : ""}
            </option>
          ))}
        </select>
      </Field>
      {!connections.length && (
        <Link className="text-sm font-medium text-accent hover:underline" to="/connections">
          {t("http.manageConnections")}
        </Link>
      )}
      <div className="grid grid-cols-[6.5rem_1fr] gap-2">
        <Field label={t("http.method")}>
          <select className="input" value={cfg.method} onChange={(e) => set({ method: e.target.value as "GET" | "POST", ...(e.target.value === "GET" ? { body: [] } : {}) })}>
            <option value="GET">GET</option>
            <option value="POST">POST</option>
          </select>
        </Field>
        <Field label={t("http.path")}>
          <input className="input font-mono text-sm" dir="ltr" value={cfg.path} onChange={(e) => set({ path: e.target.value })} placeholder="/availability" />
        </Field>
      </div>
      {paramList("query")}
      {cfg.method === "POST" && paramList("body")}

      <div className="space-y-2">
        <span className="label">{t("http.response")}</span>
        <p className="hint">{t("http.responseHint")}</p>
        {response.map((r, i) => (
          <div key={i} className="space-y-1.5 rounded-control border border-line p-2">
            <div className="flex items-center gap-1.5">
              <input className="input" aria-label={t("http.outputName")} placeholder={t("http.outputName")} value={r.name} onChange={(e) => updateOut(i, { name: e.target.value })} />
              <button type="button" className="icon-btn shrink-0" aria-label={t("http.remove")} title={t("http.remove")} onClick={() => set({ response: response.filter((_, k) => k !== i), ...(cfg.noResultWhenEmpty === r.name ? { noResultWhenEmpty: null } : {}) })}>
                <X size={16} />
              </button>
            </div>
            <input className="input font-mono text-sm" dir="ltr" aria-label={t("http.jsonPath")} placeholder="slots[].time" value={r.path} onChange={(e) => updateOut(i, { path: e.target.value })} />
            <select className="input" aria-label={t("http.type")} value={r.type} onChange={(e) => updateOut(i, { type: e.target.value as HttpOutputType })}>
              {TYPES.map((x) => (
                <option key={x} value={x}>
                  {t(`http.types.${x}`)}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2 text-xs text-ink-muted">
              <input type="checkbox" checked={!!r.sensitive} onChange={(e) => updateOut(i, { sensitive: e.target.checked })} />
              {t("http.sensitive")}
            </label>
          </div>
        ))}
        <button type="button" className="btn btn-ghost h-9 px-2 text-sm" onClick={() => set({ response: [...response, { name: "", path: "", type: "string" }] })}>
          <Plus size={16} /> {t("http.addOutput")}
        </button>
      </div>

      <Field label={t("http.noResult")} hint={t("http.noResultHint")}>
        <select className="input" value={cfg.noResultWhenEmpty ?? ""} onChange={(e) => set({ noResultWhenEmpty: e.target.value || null })}>
          <option value="">{t("http.noResultOnly404")}</option>
          {response.filter((r) => r.name).map((r) => (
            <option key={r.name} value={r.name}>
              {t("http.noResultWhen", { name: r.name })}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}
