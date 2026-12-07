/**
 * Renderer state hook for the X-agent 2.0 multi-agent orchestration workbench.
 * Subscribes to main-process snapshot pushes via the guarded preload facade.
 */
import { useCallback, useEffect, useState } from "react";
import type { OrchestrationSnapshot } from "@shared/orchestration";

export function useOrchestration(activeLegacyCwd: string | null) {
  const [snapshot, setSnapshot] = useState<OrchestrationSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const snap = await window.xAgent.orchestration.getSnapshot();
      setSnapshot(snap);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "加载 2.0 工作台状态失败",
      });
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsub = window.xAgent.orchestration.onSnapshot((next) => {
      setSnapshot(next);
    });
    return () => unsub();
  }, [refresh]);

  // Keep project path synced when user switches to 2.0 without picking a separate folder yet
  useEffect(() => {
    if (snapshot?.enabled && !snapshot.projectPath && activeLegacyCwd) {
      void window.xAgent.orchestration.setProject(activeLegacyCwd).then(setSnapshot);
    }
  }, [snapshot?.enabled, snapshot?.projectPath, activeLegacyCwd]);

  const runAction = useCallback(
    async <T,>(
      fn: () => Promise<T>,
      successNotice?: string,
    ): Promise<T | undefined> => {
      setBusy(true);
      try {
        const res = await fn();
        if (
          res &&
          typeof res === "object" &&
          "ok" in res &&
          (res as { ok: boolean }).ok === false
        ) {
          const r = res as { error?: string; errors?: string[]; blockers?: string[] };
          const msg =
            r.error ??
            r.errors?.join("；") ??
            r.blockers?.join("；") ??
            "操作未通过校验";
          setNotice({ kind: "error", text: msg });
        } else if (successNotice) {
          setNotice({ kind: "info", text: successNotice });
        } else {
          setNotice(null);
        }
        await refresh();
        return res;
      } catch (err) {
        setNotice({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  useEffect(() => {
    if (!notice || notice.kind !== "info") return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const toggleMode = useCallback(
    async (enabled: boolean) => {
      setBusy(true);
      try {
        const next = await window.xAgent.orchestration.setEnabled(enabled);
        setSnapshot(next);
        if (enabled && !next.environment) {
          void window.xAgent.orchestration.probeEnvironment(true).then(() => refresh());
        }
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  return {
    snapshot,
    busy,
    notice,
    clearNotice: () => setNotice(null),
    refresh,
    runAction,
    toggleMode,
  };
}
