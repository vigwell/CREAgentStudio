import { Suspense, useEffect, useRef, useState } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { Activity, Gauge, Library, Loader2, PlugZap, Stethoscope, Workflow } from "lucide-react";
import { AppShell } from "./ui/AppShell";
import { LanguageMenu } from "./ui/LanguageMenu";
import { EditorSkeleton, ListPageSkeleton, Skeleton } from "./ui/Skeleton";
import { prefetch } from "./api/query";
import { AgentEditorPage } from "./pages/lazy";
import { AgentRelease } from "./pages/AgentRelease";
import { RunDetailPage, RunInspector } from "./pages/RunInspector";
import { Monitoring } from "./pages/Monitoring";
import { useTranslation } from "react-i18next";
import { api, ApiError, type StudioUser } from "./api/client";
import { signIn, signOut } from "./auth/msal";
import { KnowledgeList } from "./pages/KnowledgeList";
import { ImportWizard } from "./pages/ImportWizard";
import { RevisionPage } from "./pages/RevisionPage";
import { AgentsList } from "./pages/AgentsList";
import { VOICE_AGENTS } from "./features";

import { ClinicProfiles } from "./pages/ClinicProfiles";
import { Connections } from "./pages/Connections";
import { AgentRuns } from "./pages/AgentRuns";

type MeState =
  | { kind: "loading" }
  | { kind: "ok"; user: StudioUser }
  | { kind: "noAccess" }
  | { kind: "expired" }
  | { kind: "starting" }
  | { kind: "failed" };

/** While the Studio wakes up after a quiet period (the database resumes), retry every 5 s for up to 2 minutes. */
export const START_RETRY_MS = 5_000;
export const START_MAX_TRIES = 24;

/** Why the first request failed, in the terms the person can act on. */
export function startFailure(err: unknown): "noAccess" | "expired" | "starting" | "redirecting" | "failed" {
  if (err instanceof ApiError) {
    if (err.status === 403) return "noAccess";
    if (err.status === 401) return "expired";
    if (err.status >= 500) return "starting";
    return "failed";
  }
  const name = (err as Error | undefined)?.name;
  // The sign-in page is opening (session ended): nothing to show meanwhile.
  if (name === "InteractionRequiredAuthError" || (err as Error | undefined)?.message === "signing in") return "redirecting";
  // Network error (offline, or the server restarting after a deploy).
  if (err instanceof TypeError) return "starting";
  return "failed";
}

export function App({ initialAccount }: { initialAccount: string | null }) {
  const { t } = useTranslation();
  const [me, setMe] = useState<MeState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const tries = useRef(0);

  useEffect(() => {
    if (!initialAccount) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    api<{ user: StudioUser }>("/me")
      .then((r) => {
        if (!cancelled) setMe({ kind: "ok", user: r.user });
      })
      .catch((err) => {
        if (cancelled) return;
        const why = startFailure(err);
        if (why === "redirecting") return;
        if (why === "starting") {
          tries.current += 1;
          if (tries.current <= START_MAX_TRIES) {
            setMe({ kind: "starting" });
            timer = setTimeout(() => setAttempt((a) => a + 1), START_RETRY_MS);
            return;
          }
          setMe({ kind: "failed" });
          return;
        }
        setMe({ kind: why });
      });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [initialAccount, attempt]);

  const retryNow = () => {
    tries.current = 0;
    setMe({ kind: "loading" });
    setAttempt((a) => a + 1);
  };


  if (!initialAccount) {
    return (
      <Centered>
        <h1 className="text-title font-semibold">{t("app.title")}</h1>
        <p className="text-sm text-ink-muted">{t("app.tagline")}</p>
        <button className="btn btn-primary w-full" onClick={() => void signIn()}>
          {t("app.signIn")}
        </button>
        <LanguageMenu />
      </Centered>
    );
  }
  if (me.kind === "loading") return <ShellSkeleton />;
  if (me.kind === "noAccess") {
    return (
      <Centered>
        <p className="text-sm text-ink">{t("app.noAccess")}</p>
        <button className="btn" onClick={() => void signOut()}>
          {t("app.signOut")}
        </button>
      </Centered>
    );
  }
  if (me.kind === "expired") {
    return (
      <Centered>
        <h1 className="text-lg font-semibold text-ink">{t("app.expired")}</h1>
        <p className="text-sm text-ink-muted">{t("app.expiredHint")}</p>
        <button className="btn btn-primary w-full" onClick={() => void signIn()}>
          {t("app.signInAgain")}
        </button>
      </Centered>
    );
  }
  if (me.kind === "starting") {
    return (
      <Centered>
        <div role="status" aria-live="polite" className="flex flex-col items-center gap-2">
          <Loader2 size={22} className="animate-spin text-ink-subtle" aria-hidden="true" />
          <h1 className="text-lg font-semibold text-ink">{t("app.starting")}</h1>
          <p className="text-sm text-ink-muted">{t("app.startingHint")}</p>
        </div>
      </Centered>
    );
  }
  if (me.kind === "failed") {
    return (
      <Centered>
        <h1 className="text-lg font-semibold text-ink">{t("app.loadFailed")}</h1>
        <p className="text-sm text-ink-muted">{t("app.loadFailedHint")}</p>
        <div className="flex w-full flex-col gap-2">
          <button className="btn btn-primary w-full" onClick={retryNow}>
            {t("app.tryAgain")}
          </button>
          <button className="btn btn-ghost w-full" onClick={() => void signOut()}>
            {t("app.signOut")}
          </button>
        </div>
      </Centered>
    );
  }

  const user = me.user;
  const nav = [
    { to: "/knowledge", label: t("nav.knowledge"), icon: Library, warm: () => prefetch("/knowledge/sources") },
    { to: "/agents", label: t("nav.agents"), icon: Workflow, warm: () => prefetch("/agents") },
    { to: "/connections", label: t("nav.connections"), icon: PlugZap, warm: () => prefetch("/connections") },
    // Clinic & exam profiles serve voice scheduling only.
    ...(VOICE_AGENTS ? [{ to: "/clinic-profiles", label: t("nav.profiles"), icon: Stethoscope, warm: () => prefetch("/clinic-profiles") }] : []),
    { to: "/runs", label: t("nav.runs"), icon: Activity, warm: () => prefetch("/runs") },
    { to: "/monitoring", label: t("nav.monitoring"), icon: Gauge, warm: () => prefetch("/monitoring?days=30") },
  ];
  return (
    <AppShell
      nav={nav}
      user={{ name: user.displayName ?? user.email ?? "", role: t(`roles.${user.role}`), email: user.email }}
      onSignOut={() => void signOut()}
    >
      <Routes>
        <Route path="/" element={<Navigate to="/knowledge" replace />} />
        <Route path="/knowledge" element={<KnowledgeList user={user} />} />
        <Route path="/knowledge/:sourceId/import" element={<ImportWizard />} />
        <Route path="/knowledge/revisions/:revisionId" element={<RevisionPage user={user} />} />
        <Route path="/agents" element={<AgentsList user={user} />} />
        <Route
          path="/agents/:agentId"
          element={
            <Suspense fallback={<EditorSkeleton />}>
              <AgentEditorPage user={user} />
            </Suspense>
          }
        />
        <Route path="/agents/:agentId/runs" element={<AgentRuns />} />
        <Route path="/agents/:agentId/release" element={<AgentRelease user={user} />} />
        <Route path="/runs" element={<RunInspector />} />
        <Route path="/monitoring" element={<Monitoring />} />
        <Route path="/runs/:runId" element={<RunDetailPage />} />
        <Route path="/clinic-profiles" element={<ClinicProfiles user={user} />} />
        <Route path="/connections" element={<Connections user={user} />} />
        <Route path="*" element={<Navigate to="/knowledge" replace />} />
      </Routes>
    </AppShell>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="card flex w-full max-w-sm flex-col items-center gap-4 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-panel bg-accent text-base font-bold text-accent-ink">CRE</span>
        {children}
      </div>
    </div>
  );
}

/** Signing in: the shell's outline right away, filled once the user is known. */
function ShellSkeleton() {
  return (
    <div className="min-h-screen" aria-busy="true">
      <div className="fixed inset-y-0 start-0 hidden w-16 border-e border-line bg-surface md:block xl:w-60" />
      <div className="md:ps-16 xl:ps-60">
        <div className="flex h-14 items-center gap-3 border-b border-line bg-surface px-4 sm:px-6">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="ms-auto h-8 w-40" />
        </div>
        <div className="mx-auto max-w-[1680px] px-4 py-6 sm:px-6 lg:px-8">
          <ListPageSkeleton />
        </div>
      </div>
    </div>
  );
}
