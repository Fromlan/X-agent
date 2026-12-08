/** Mount only the collaboration workspace, including during first load and recovery. */
import { useEffect, useState } from "react";
import type { ClientPrefs } from "@shared/ipc";
import { useAppUpdate } from "./hooks/useAppUpdate";
import { UpdateBanner } from "./components/UpdateBanner";
import { TopBar } from "./components/TopBar";
import { SettingsPanel } from "./components/SettingsPanel";
import { OrchestrationWorkbench } from "./components/orchestration/OrchestrationWorkbench";
import { useOrchestration } from "./hooks/useOrchestration";
import { useWindowChrome } from "./hooks/useWindowChrome";

/** Keep window controls and retry available even when the first snapshot fails. */
export default function App() {
  const workbench = useOrchestration();
  const [prefs, setPrefs] = useState<ClientPrefs | null>(null);
  const [error, setError] = useState("");
  const [settings, setSettings] = useState(false);
  const update = useAppUpdate({ onError: setError });
  const chrome = useWindowChrome(setError);

  useEffect(() => {
    let active = true;
    void window.xAgent.prefs.get().then((next) => {
      if (active) setPrefs(next);
    }).catch((err) => { if (active) setError(String(err)); });
    const frame = requestAnimationFrame(() => void window.xAgent.notifyAppReady());
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === ",") {
        event.preventDefault();
        setSettings(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (prefs) document.body.dataset.theme = prefs.themeId + "-" + prefs.colorMode;
  }, [prefs]);

  return (
    <div className="app-shell" data-maximized={chrome.maximized}>
      <TopBar maximized={chrome.maximized} onWindowAction={chrome.control} />
      {update.showBanner && update.status && <UpdateBanner status={update.status} busy={update.busy}
        onUpdate={() => void update.downloadOrInstall()} onDismiss={update.dismiss} />}
      {error && <div role="alert">{error}<button onClick={() => setError("")}>关闭</button></div>}
      {workbench.snapshot ? (
        <OrchestrationWorkbench
          key={workbench.snapshot.projectPath ?? ""}
          snapshot={workbench.snapshot}
          busy={workbench.busy}
          notice={workbench.notice}
          onClearNotice={workbench.clearNotice}
          onOpenSettings={() => setSettings(true)}
          runAction={workbench.runAction}
        />
      ) : workbench.notice ? (
        <div role="alert">{workbench.notice.text}
          <button className="btn" onClick={() => void workbench.refresh()}>重试</button>
        </div>
      ) : <div role="status">正在加载协作工作台…</div>}
      {settings && prefs && (
        <SettingsPanel prefs={prefs} cwd={workbench.snapshot?.projectPath ?? null}
          onPrefsChanged={setPrefs} onClose={() => setSettings(false)} />
      )}
    </div>
  );
}
