/**
 * `AppSettingsPanel` —— Issue #61 主题 F C-201 (2026-08-31).
 *
 * 把 App.tsx 内的 SettingsPanel 包装抽成独立组件, props 收敛到
 * 必要的 state + actions。
 */
import type { SettingsTab } from "./SettingsPanel";
import type {
  AuthStatus,
  BashCheckResult,
  ClientPrefs,
  GitCheckResult,
  PiCliStatus,
} from "@shared/ipc";
import type { Dispatch, SetStateAction } from "react";
import { lazy, Suspense, useCallback } from "react";
import { useOverlayPresence } from "../hooks/useOverlayPresence";

// Load the six settings pages only when opening the dialog. Keep the presence
// hook in the initial bundle to retain the mounted panel during its exit.
const SettingsPanel = lazy(async () => ({ default: (await import("./SettingsPanel")).SettingsPanel }));

export type AppSettingsPanelProps = {
  open: boolean;
  prefs: ClientPrefs;
  cwd: string | null;
  initialTab: SettingsTab | undefined;
  hasActiveSession: boolean;
  onClose: () => void;
  onToggleTool: (tool: string) => Promise<void>;
  onPrefsChanged: (p: ClientPrefs) => void;
  onBashChanged: Dispatch<SetStateAction<BashCheckResult | null>>;
  onGitChanged: Dispatch<SetStateAction<GitCheckResult | null>>;
  onPiCliChanged: Dispatch<SetStateAction<PiCliStatus | null>>;
  onProvidersChanged: () => Promise<void>;
  setAuth: Dispatch<SetStateAction<AuthStatus | null>>;
};

export function AppSettingsPanel(props: AppSettingsPanelProps) {
  const {
    open,
    prefs,
    cwd,
    initialTab,
    hasActiveSession,
    onClose,
    onToggleTool,
    onPrefsChanged,
    onBashChanged,
    onGitChanged,
    onPiCliChanged,
    onProvidersChanged,
    setAuth,
  } = props;

  const handlePrefsChanged = useCallback(
    (p: ClientPrefs) => {
      onPrefsChanged(p);
      document.body.dataset.theme = `${p.themeId}-${p.colorMode}`;
    },
    [onPrefsChanged],
  );

  const handleProvidersChanged = useCallback(async () => {
    await onProvidersChanged();
    setAuth(await window.xAgent.prefs.checkAuth());
  }, [onProvidersChanged, setAuth]);

  const { present, ref } = useOverlayPresence<HTMLDivElement>(open);
  if (!present) return null;
  return (
    <Suspense fallback={null}>
      <SettingsPanel
        backdropRef={ref}
        open={open}
        prefs={prefs}
        cwd={cwd}
        initialTab={initialTab}
        onClose={onClose}
        onToggleTool={onToggleTool}
        hasActiveSession={hasActiveSession}
        onPrefsChanged={handlePrefsChanged}
        onBashChanged={onBashChanged}
        onGitChanged={onGitChanged}
        onPiCliChanged={onPiCliChanged}
        onProvidersChanged={handleProvidersChanged}
      />
    </Suspense>
  );
}
