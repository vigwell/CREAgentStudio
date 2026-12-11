/**
 * What another app (CRE) needs to run a published agent without knowing its
 * graph: the inputs to ask for (typed, labelled in each language), the outputs
 * it returns and whether it is shown as a form or a chat.
 */
import { inputFieldsOf } from "../agents/service.js";
import { NOTE_MAX_CHARS } from "../runtime/aiSteps.js";
import type { RunResult } from "../runtime/engine.js";

export type Lang = "en" | "he" | "ar" | "fr" | "es";
export type Labels = Partial<Record<Lang, string>> & { en: string };
export type InputType = "text" | "longtext" | "number" | "dropdown" | "date";
export type Interaction = "form" | "chat";

export interface InputDef {
  name: string;
  type: InputType;
  label: Labels;
  required: boolean;
  options?: { value: string; label: Labels }[];
  /** longtext: maximum length. */
  maxLength?: number;
  /** A scanned referral (PDF or image) can be read into this field: POST /public/referrals/text. */
  file?: { accept: string; maxMb: number };
  /** Read by API call blocks (clinic APIs). */
  source?: "api";
}

export interface OutputDef {
  name: string;
  type: "text" | "table" | "json" | "report";
  label: Labels;
}

const YES_NO = [
  { value: "true", label: { en: "Yes", he: "כן", ar: "نعم", fr: "Oui", es: "Sí" } },
  { value: "false", label: { en: "No", he: "לא", ar: "لا", fr: "Non", es: "No" } },
];
const SEX = [
  { value: "female", label: { en: "Female", he: "נקבה", ar: "أنثى", fr: "Femme", es: "Mujer" } },
  { value: "male", label: { en: "Male", he: "זכר", ar: "ذكر", fr: "Homme", es: "Hombre" } },
  { value: "unknown", label: { en: "Unknown", he: "לא ידוע", ar: "غير معروف", fr: "Inconnu", es: "Desconocido" } },
];
const REFERRAL_FILE = { accept: ".pdf,.jpg,.jpeg,.png,.gif,.bmp", maxMb: 30 };

/** The patient / referral values the engine accepts, as the Studio's Test runs form shows them. */
const KNOWN: Record<string, Omit<InputDef, "name" | "required">> = {
  clinicalNote: {
    type: "longtext",
    label: { en: "Clinical note / referral text", he: "הערה קלינית / טקסט ההפניה", ar: "ملاحظة سريرية / نص الإحالة", fr: "Note clinique / texte de la demande", es: "Nota clínica / texto de la derivación" },
    maxLength: NOTE_MAX_CHARS,
    file: REFERRAL_FILE,
  },
  priors: { type: "longtext", label: { en: "Prior imaging / reports", he: "בדיקות הדמיה / דוחות קודמים", ar: "التصوير / التقارير السابقة", fr: "Imagerie / comptes rendus antérieurs", es: "Imágenes / informes previos" }, maxLength: NOTE_MAX_CHARS },
  labs: { type: "longtext", label: { en: "Laboratory results", he: "תוצאות מעבדה", ar: "نتائج المختبر", fr: "Résultats de laboratoire", es: "Resultados de laboratorio" }, maxLength: NOTE_MAX_CHARS },
  diagnoses: { type: "longtext", label: { en: "Diagnoses", he: "אבחנות", ar: "التشخيصات", fr: "Diagnostics", es: "Diagnósticos" }, maxLength: NOTE_MAX_CHARS },
  ageYears: { type: "number", label: { en: "Age (years)", he: "גיל (שנים)", ar: "العمر (بالسنوات)", fr: "Âge (années)", es: "Edad (años)" } },
  sex: { type: "dropdown", label: { en: "Sex", he: "מין", ar: "الجنس", fr: "Sexe", es: "Sexo" }, options: SEX },
  pediatric: { type: "dropdown", label: { en: "Pediatric patient", he: "מטופל ילד", ar: "مريض طفل", fr: "Patient pédiatrique", es: "Paciente pediátrico" }, options: YES_NO },
  egfr: { type: "number", label: { en: "eGFR", he: "eGFR", ar: "eGFR", fr: "DFGe", es: "TFGe" } },
  contrastAllergy: { type: "dropdown", label: { en: "Contrast allergy", he: "אלרגיה לחומר ניגוד", ar: "حساسية من مادة التباين", fr: "Allergie au produit de contraste", es: "Alergia al contraste" }, options: YES_NO },
  pregnant: { type: "dropdown", label: { en: "Pregnant", he: "הריון", ar: "حمل", fr: "Grossesse", es: "Embarazo" }, options: YES_NO },
  indicationCode: { type: "text", label: { en: "Indication code", he: "קוד התוויה", ar: "رمز الاستطباب", fr: "Code d’indication", es: "Código de indicación" } },
  hasIndication: { type: "dropdown", label: { en: "Indication present", he: "קיימת התוויה", ar: "يوجد استطباب", fr: "Indication présente", es: "Hay indicación" }, options: YES_NO },
};
/** Form order: the referral first, then the patient values. */
const ORDER = ["clinicalNote", "priors", "labs", "diagnoses", "ageYears", "sex", "pediatric", "egfr", "contrastAllergy", "pregnant", "indicationCode", "hasIndication"];

/** "patientId" → "Patient id"; API inputs are named by the agent's author. */
function humanize(name: string): string {
  const s = name.replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The inputs a frozen version reads, typed and in form order. */
export function inputsOf(manifest: unknown): InputDef[] {
  const fields = inputFieldsOf(manifest) ?? ORDER;
  const known = ORDER.filter((f) => fields.includes(f));
  const api = fields.filter((f) => !(f in KNOWN));
  // The referral text is the one input every referral agent needs.
  const required = (name: string) => name === "clinicalNote" || api.includes(name);
  return [
    ...known.map((name) => ({ name, ...KNOWN[name], required: required(name) })),
    ...api.map((name): InputDef => ({ name, type: /date/i.test(name) ? "date" : "text", label: { en: humanize(name) }, required: true, source: "api" })),
  ];
}

export const OUTPUTS: OutputDef[] = [
  { name: "summary", type: "text", label: { en: "Summary", he: "סיכום", ar: "ملخص", fr: "Résumé", es: "Resumen" } },
  { name: "findings", type: "table", label: { en: "Findings", he: "ממצאים", ar: "النتائج", fr: "Résultats", es: "Hallazgos" } },
  { name: "report", type: "report", label: { en: "Report text", he: "טקסט לדוח", ar: "نص التقرير", fr: "Texte du compte rendu", es: "Texto del informe" } },
  { name: "result", type: "json", label: { en: "Full result (JSON)", he: "התוצאה המלאה (JSON)", ar: "النتيجة الكاملة (JSON)", fr: "Résultat complet (JSON)", es: "Resultado completo (JSON)" } },
];

/** Form or chat, as the agent's author chose (scope.interaction); form by default. */
export function interactionOf(scope: unknown): Interaction {
  const s = typeof scope === "string" ? safeJson(scope) : scope;
  return (s as { interaction?: unknown } | null)?.interaction === "chat" ? "chat" : "form";
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/**
 * Turn form values into the engine's manual values: only the version's inputs,
 * trimmed; empty means "not given"; dropdown values must be one of the options.
 */
export function manualValuesFrom(inputs: InputDef[], values: Record<string, unknown>): { values: Record<string, unknown>; errors: { field: string; message: string }[] } {
  const out: Record<string, unknown> = {};
  const errors: { field: string; message: string }[] = [];
  const byName = new Map(inputs.map((i) => [i.name, i]));
  for (const key of Object.keys(values ?? {})) if (!byName.has(key)) errors.push({ field: key, message: "not an input of this agent" });
  for (const def of inputs) {
    const raw = values?.[def.name];
    const text = raw === undefined || raw === null ? "" : typeof raw === "string" ? raw.trim() : String(raw);
    if (!text) {
      if (def.required) errors.push({ field: def.name, message: "required" });
      continue;
    }
    if (def.type === "number" && !Number.isFinite(Number(text))) {
      errors.push({ field: def.name, message: "expected a number" });
      continue;
    }
    if (def.type === "dropdown" && !def.options!.some((o) => o.value === text)) {
      errors.push({ field: def.name, message: "not one of the options" });
      continue;
    }
    if (def.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      errors.push({ field: def.name, message: "expected a date (YYYY-MM-DD)" });
      continue;
    }
    if (def.maxLength && text.length > def.maxLength) {
      errors.push({ field: def.name, message: `at most ${def.maxLength} characters` });
      continue;
    }
    out[def.name] = def.type === "number" ? Number(text) : text;
  }
  return { values: out, errors };
}

export interface FindingRow {
  title: string;
  severity: string;
  detail: string | null;
  details: { label: string; value: string }[];
}

export interface PublicResult {
  outcome: string;
  summary: string | null;
  findings: FindingRow[];
  missingInputs: string[];
  report: string;
  durationMs: number | null;
}

/** A finished run in the shapes the outputs promise (text, table, report); the JSON is the run itself. */
export function shapeResult(r: Pick<RunResult, "outcome" | "findings" | "missingInputs" | "summary" | "durationMs">): PublicResult {
  const findings = (r.findings ?? []).map((f) => ({ title: f.title, severity: f.severity, detail: f.detail ?? null, details: f.details ?? [] }));
  const summary = r.summary?.text?.trim() || null;
  const lines: string[] = [];
  if (summary) lines.push(summary);
  for (const f of findings) {
    lines.push([f.title, f.detail].filter(Boolean).join(": "));
    for (const d of f.details) lines.push(`  ${d.label}: ${d.value}`);
  }
  return {
    outcome: r.outcome,
    summary,
    findings,
    missingInputs: r.missingInputs ?? [],
    report: lines.join("\n"),
    durationMs: r.durationMs ?? null,
  };
}
