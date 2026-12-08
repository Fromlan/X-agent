/** Show settings used by the collaboration workspace and its editor connection. */
import { useState } from "react";
import { Gamepad2, Settings2, Wrench, X, type LucideIcon } from "lucide-react";
import { GODOT_TOOLS, type ClientPrefs } from "@shared/ipc";
import { useModalFocus } from "../hooks/useModalFocus";
import { ThemePicker } from "./settings/ThemePicker";
import { DiagnosticsSettings } from "./settings/DiagnosticsSettings";
import { GodotSettingsPage } from "./settings/GodotSettingsPage";

type SettingsTab = "general" | "tools" | "godot";
type Props = {
  prefs: ClientPrefs;
  cwd: string | null;
  onPrefsChanged: (prefs: ClientPrefs) => void;
  onClose: () => void;
};

/** Keep unrelated saved preferences intact when editing appearance or Godot permissions. */
export function SettingsPanel({ prefs, cwd, onPrefsChanged, onClose }: Props) {
  const [tab, setTab] = useState<SettingsTab>("general");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const panelRef = useModalFocus<HTMLDivElement>(true, onClose);
  const requestClose = onClose;

  /** Wait for persistence before displaying the changed permission. */
  async function save(patch: Partial<ClientPrefs>) {
    setSaving(true);
    setError("");
    try { onPrefsChanged(await window.xAgent.prefs.set(patch)); }
    catch (err) { setError(String(err)); }
    finally { setSaving(false); }
  }

  const tabs: { id: SettingsTab; label: string; icon: LucideIcon }[] = [
    { id: "general", label: "通用", icon: Settings2 },
    { id: "tools", label: "工具", icon: Wrench },
    { id: "godot", label: "Godot", icon: Gamepad2 },
  ];

  return (
    <div className="modal-backdrop" role="presentation" onClick={() => void requestClose()}>
      <div
        ref={panelRef}
        className="modal-panel settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>设置</h2>
          <button type="button" className="btn btn-ghost btn-icon" aria-label="关闭设置" title="关闭设置" onClick={() => void requestClose()}>
            <X size={14} />
          </button>
        </div>

        <div className="settings-layout">
          <nav className="settings-nav">
            {tabs.map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-current={tab === t.id ? "page" : undefined}
                  className={
                    tab === t.id
                      ? "settings-nav-item active"
                      : "settings-nav-item"
                  }
                  onClick={() => setTab(t.id)}
                >
                  <Icon size={14} />
                  {t.label}
                </button>
              );
            })}
          </nav>

          <div className="settings-content">
            {error && <div role="alert">{error}</div>}
            {tab === "general" && <>
              <h3>外观</h3>
              <button className="btn" disabled={saving} onClick={() => void save({ colorMode: prefs.colorMode === "dark" ? "light" : "dark" })}>
                {prefs.colorMode === "dark" ? "切换到浅色" : "切换到深色"}
              </button>
              <ThemePicker prefs={prefs} onPrefsChanged={onPrefsChanged} />
              <DiagnosticsSettings open />
            </>}
            {tab === "tools" && <div className="tool-grid">
              {GODOT_TOOLS.map((tool) => {
                const checked = prefs.tools.includes(tool);
                return <label key={tool} className="tool-check">
                  <input type="checkbox" checked={checked} disabled={saving}
                    onChange={() => void save({ tools: checked ? prefs.tools.filter((id) => id !== tool) : [...prefs.tools, tool] })} />
                  <span>{tool}</span>
                </label>;
              })}
            </div>}
            {tab === "godot" && <GodotSettingsPage key={cwd} open prefs={prefs} cwd={cwd}
              onPrefsChanged={onPrefsChanged} onOpenTools={() => setTab("tools")} />}
          </div>
        </div>
      </div>
    </div>
  );
}
