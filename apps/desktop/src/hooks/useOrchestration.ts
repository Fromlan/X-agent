/**
 * Renderer state hook for the X-agent 2.0 multi-agent orchestration workbench.
 * Subscribes to main-process snapshot pushes via the guarded preload facade.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { OrchestrationSnapshot } from "@shared/orchestration";

/** Subscribe to the sole workspace and surface failed initial reads for retry. */
export function useOrchestration() {
  const [snapshot, setSnapshot] = useState<OrchestrationSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);

  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++revision.current;
    try {
      const snap = await window.xAgent.orchestration.getSnapshot();
      if (request === revision.current) setSnapshot(snap);
    } catch (err) {
      if (request !== revision.current) return;
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "加载 2.0 工作台状态失败",
      });
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsub = window.xAgent.orchestration.onSnapshot((next) => {
      revision.current++;
      setSnapshot(next);
    });
    return () => { revision.current++; unsub(); };
  }, [refresh]);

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

  return {
    snapshot,
    busy,
    notice,
    clearNotice: () => setNotice(null),
    refresh,
    runAction,
  };
}
