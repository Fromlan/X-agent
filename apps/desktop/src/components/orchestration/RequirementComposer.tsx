/** Keep separate normal and urgent drafts in memory while the project is open. */
import { useEffect, useRef, useState } from "react";
import { ArrowUp, ChevronDown, Flame, X } from "lucide-react";
import type { ExecutionProfile } from "@shared/orchestration";

export type DraftMode = "normal" | "hotfix";
export type DraftCache = Record<DraftMode, { title: string; description: string }>;
interface Props {
  cache: DraftCache;
  mode: DraftMode | null;
  busy: boolean;
  activeTitle?: string;
  onClose: () => void;
  onSubmit: (mode: DraftMode, title: string, description: string, profile: ExecutionProfile) => Promise<boolean>;
}

const empty = { title: "", description: "" };

/** Submit only explicit user input and retain it until the runtime accepts the request. */
export function RequirementComposer({ cache, mode, busy, activeTitle, onClose, onSubmit }: Props) {
  const [drafts, setDrafts] = useState(cache);
  const [profile, setProfile] = useState<ExecutionProfile>("standard");
  const titleRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (mode) titleRef.current?.focus(); }, [mode]);
  if (!mode) return null;
  const urgent = mode === "hotfix";
  const draft = drafts[mode];
  const title = draft.title.trim();

  /** Keep the other draft intact when switching between creation modes. */
  function update(next: typeof empty) {
    if (!mode) return;
    cache[mode] = next;
    setDrafts({ ...cache });
  }

  /** Guard composition events and keep failed submissions editable. */
  async function submit() {
    if (!mode || busy || !title) return;
    if (await onSubmit(mode, title, draft.description.trim() || title, profile)) update(empty);
  }

  return (
    <section className="orch-create orch-section-stack" onKeyDown={(e) => {
      if (e.nativeEvent.isComposing || busy) return;
      if (e.key === "Escape") onClose();
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void submit();
      }
    }}>
      <div className="orch-row-between">
        <h1 className="orch-req-heading">{urgent ? "紧急热修" : "新建需求"}</h1>
        <button className="orch-btn orch-btn-ghost orch-btn-icon" disabled={busy}
          aria-label="收起草稿" title="收起草稿 (Esc)" onClick={onClose}><X size={16} /></button>
      </div>
      {urgent && activeTitle && <div className="orch-banner orch-banner-warning">
        <Flame size={15} /> 开始热修将搁置「{activeTitle}」
      </div>}
      <div className="orch-hero-card">
        <input ref={titleRef} className="orch-draft-title" aria-label="需求标题" disabled={busy}
          placeholder="需求标题（如：添加土狼时间跳跃）" value={draft.title}
          onChange={(e) => update({ ...draft, title: e.target.value })} />
        <textarea className="orch-composer-textarea" disabled={busy} aria-label="需求描述"
          placeholder="目标、验收要点与约束" value={draft.description}
          onChange={(e) => update({ ...draft, description: e.target.value })} />
        <div className="orch-composer-footer">
          {urgent ? <span className="orch-muted">快速轨道</span> : (
            <div className="orch-select-wrap">
              <select className="orch-select" aria-label="执行轨道" disabled={busy} value={profile}
                onChange={(e) => setProfile(e.target.value as ExecutionProfile)}>
                <option value="quick">快速 · 调整参数或单个脚本</option>
                <option value="standard">标准 · 常规功能</option>
                <option value="full">完整 · 核心玩法或架构</option>
              </select>
              <ChevronDown size={13} className="orch-select-chevron" />
            </div>
          )}
          <div className="orch-row">
            <kbd>Ctrl + Enter</kbd>
            <button className="orch-btn orch-btn-primary" disabled={busy || !title} onClick={() => void submit()}>
              {urgent ? "开始热修" : "加入队列"} <ArrowUp size={15} />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
