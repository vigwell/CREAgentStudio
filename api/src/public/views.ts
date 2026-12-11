/**
 * A finished run as structured data for an application-style page (CRE): the
 * MRI protocol workflow, ACR decision support, API calls the workflow made,
 * and anything else as findings. Built from the stored trace and findings, so
 * nothing is re-computed and nothing is guessed.
 */
import type { Finding, NodeTrace, RunResult } from "../runtime/engine.js";

export interface Field {
  label: string;
  value: string;
}

export interface MriView {
  /** selected | conflict | unresolved | anatomy_unresolved | not_reached */
  status: string;
  anatomy: string | null;
  pediatric: boolean | null;
  protocol: { code: string | null; name: string | null; fields: Field[] } | null;
  explanation: string | null;
  /** conflict: the rows that matched, for clinical review. */
  candidateRows: string[];
}

export interface AcrRule {
  ruleId: string;
  recommendedExam: string | null;
  explanation: string | null;
  fields: Field[];
}

export interface AcrView {
  /** selected | unresolved | topic_unresolved | modality_unsupported | not_reached */
  status: string;
  topic: string | null;
  modality: string | null;
  primary: AcrRule | null;
  related: AcrRule[];
}

export interface ApiCallView {
  label: string;
  method: string;
  path: string;
  /** ok | http_error | timeout | network | blocked | too_large | bad_json | not_configured | no_result */
  result: string;
  httpStatus: number | null;
  ms: number;
  /** The mapped response fields (sensitive ones masked); lists of records become tables. */
  fields: { name: string; value: unknown }[];
  error: string | null;
}

export interface RunView {
  kind: "mri_protocol" | "acr" | "generic";
  mri: MriView | null;
  acr: AcrView | null;
  apiCalls: ApiCallView[];
  /** Findings that no section above shows (missing input, decisions, synthesis, …). */
  otherFindings: { code: string; title: string; detail: string | null; severity: string; fields: Field[] }[];
  missingInputs: string[];
  summary: string | null;
}

const str = (v: unknown) => (v === undefined || v === null || v === "" ? null : String(v));
const step = (trace: NodeTrace[], type: string) => trace.find((t) => t.type === type);
const fieldsOf = (f: Finding | undefined): Field[] => (f?.details ?? []).map((d) => ({ label: d.label, value: d.value }));

const MRI_CODES = new Set(["ANATOMY_UNRESOLVED", "PROTOCOL_SELECTED", "PROTOCOL_CONFLICT", "PROTOCOL_UNRESOLVED"]);
const ACR_CODES = new Set(["ACR_TOPIC_UNRESOLVED", "ACR_MODALITY_UNSUPPORTED", "ACR_RULE_PRIMARY", "ACR_RULE_RELATED", "ACR_RULE_UNRESOLVED"]);

function mriView(r: Pick<RunResult, "trace" | "findings">): MriView | null {
  const det = step(r.trace, "anatomy_detection");
  const sel = step(r.trace, "protocol_selection");
  if (!det && !sel) return null;
  const f = (code: string) => r.findings.find((x) => x.code === code);
  const selected = f("PROTOCOL_SELECTED");
  const conflict = f("PROTOCOL_CONFLICT");
  const status = f("ANATOMY_UNRESOLVED")
    ? "anatomy_unresolved"
    : selected
      ? "selected"
      : conflict
        ? "conflict"
        : f("PROTOCOL_UNRESOLVED")
          ? "unresolved"
          : "not_reached";
  const ped = det?.outputs?.pediatric;
  return {
    status,
    anatomy: str(det?.outputs?.anatomy),
    pediatric: typeof ped === "boolean" ? ped : null,
    protocol: selected ? { code: str(sel?.outputs?.protocolCode), name: str(sel?.outputs?.protocolName), fields: fieldsOf(selected) } : null,
    explanation: selected?.detail ?? conflict?.detail ?? null,
    candidateRows: conflict ? conflict.evidence.map((e) => e.rowId) : [],
  };
}

function rule(x: Finding): AcrRule {
  const id = x.evidence[0]?.rowId ?? "";
  const exam = x.code === "ACR_RULE_PRIMARY" ? x.title.replace(/^Review ACR rule [^:]+:?\s*/, "").trim() : null;
  return { ruleId: id, recommendedExam: exam || null, explanation: x.detail ?? null, fields: fieldsOf(x) };
}

function acrView(r: Pick<RunResult, "trace" | "findings">): AcrView | null {
  const det = step(r.trace, "acr_topic_detection");
  const sel = step(r.trace, "acr_rule_selection");
  if (!det && !sel) return null;
  const has = (code: string) => r.findings.some((x) => x.code === code);
  const primary = r.findings.find((x) => x.code === "ACR_RULE_PRIMARY");
  const status = has("ACR_MODALITY_UNSUPPORTED")
    ? "modality_unsupported"
    : has("ACR_TOPIC_UNRESOLVED")
      ? "topic_unresolved"
      : primary
        ? "selected"
        : has("ACR_RULE_UNRESOLVED")
          ? "unresolved"
          : "not_reached";
  const p = primary ? rule(primary) : null;
  if (p && !p.recommendedExam) p.recommendedExam = str(sel?.outputs?.recommendedExam);
  return {
    status,
    topic: str(det?.outputs?.topic),
    modality: str(det?.outputs?.modality),
    primary: p,
    related: r.findings.filter((x) => x.code === "ACR_RULE_RELATED").map(rule),
  };
}

const FIXED = new Set(["status", "ok"]);

function apiCalls(trace: NodeTrace[]): ApiCallView[] {
  return trace
    .filter((t) => t.api)
    .map((t) => {
      const a = t.api!;
      const noResult = t.port === "no_result";
      return {
        label: t.label,
        method: a.method,
        path: a.path,
        result: a.result === "ok" && noResult ? "no_result" : a.result,
        httpStatus: a.status,
        ms: a.ms,
        fields: Object.entries(t.outputs ?? {})
          .filter(([k]) => !FIXED.has(k))
          .map(([name, value]) => ({ name, value })),
        error: a.error ?? null,
      };
    });
}

export function buildView(r: Pick<RunResult, "trace" | "findings" | "missingInputs" | "summary">): RunView {
  const trace = r.trace ?? [];
  const findings = r.findings ?? [];
  const mri = mriView({ trace, findings });
  const acr = acrView({ trace, findings });
  return {
    kind: mri ? "mri_protocol" : acr ? "acr" : "generic",
    mri,
    acr,
    apiCalls: apiCalls(trace),
    otherFindings: findings
      .filter((f) => !MRI_CODES.has(f.code) && !ACR_CODES.has(f.code))
      .map((f) => ({ code: f.code, title: f.title, detail: f.detail ?? null, severity: f.severity, fields: fieldsOf(f) })),
    missingInputs: r.missingInputs ?? [],
    summary: r.summary?.text?.trim() || null,
  };
}
