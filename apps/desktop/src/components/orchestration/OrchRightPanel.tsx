/**
 * Right inspector panel for X-agent 2.0:
 *   - Team presets, per-role external agent swap, pause/resume & transparent correction nudge
 *   - Local environment & compliance health matrix (Codex / Claude / DSH / Godot / Git / SQLite)
 *   - Three-tier long-term memory viewer/editor/deleter (Personal / Project / Role)
 *   - Built-in decoupled Godot 4.7 knowledge docs search & reader
 */
import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Brain,
  ChevronDown,
  Cpu,
  Edit3,
  Pause,
  Play,
  RefreshCw,
  Search,
  Send,
  Trash2,
  Users,
} from "lucide-react";
import type {
  AgentToolId,
  MemoryTier,
  OrchestrationSnapshot,
  TeamPresetId,
} from "@shared/orchestration";

type RightTab = "team" | "health" | "memory" | "docs";

const MEMBER_STATE_LABELS: Record<string, string> = {
  idle: "空闲",
  running: "运行中",
  paused: "已暂停",
  waiting_approval: "待审批",
  quota_exhausted: "额度耗尽",
  faulted: "异常",
};

const MEMORY_TIER_LABELS: Record<string, string> = {
  personal: "个人",
  project: "项目",
  role: "角色",
};

const MEMORY_STATUS_LABELS: Record<string, string> = {
  active: "生效",
  superseded: "已废止",
  archived: "已归档",
};

interface Props {
  snapshot: OrchestrationSnapshot;
  activeReqId: string | null;
  busy: boolean;
  onApplyPreset: (presetId: TeamPresetId) => Promise<void>;
  onSwapAgent: (roleId: string, toolId: AgentToolId) => Promise<void>;
  onPauseMember: (roleId: string) => Promise<void>;
  onResumeMember: (roleId: string) => Promise<void>;
  onNudgeMember: (reqId: string, roleId: string, note: string) => Promise<boolean>;
  onProbeEnv: () => Promise<void>;
  onUpdateMemory: (id: string, title: string, content: string) => Promise<boolean>;
  onDeleteMemory: (id: string) => Promise<void>;
}

/** Keep team controls and document results available across panel toggles. */
export function OrchRightPanel({
  snapshot,
  activeReqId,
  busy,
  onApplyPreset,
  onSwapAgent,
  onPauseMember,
  onResumeMember,
  onNudgeMember,
  onProbeEnv,
  onUpdateMemory,
  onDeleteMemory,
}: Props) {
  const [tab, setTab] = useState<RightTab>("team");
  const [nudgeTarget, setNudgeTarget] = useState<string | null>(null);
  const [nudgeText, setNudgeText] = useState("");
  const [memFilter, setMemFilter] = useState<"all" | MemoryTier>("all");
  const [editingMemId, setEditingMemId] = useState<string | null>(null);
  const [editMemTitle, setEditMemTitle] = useState("");
  const [editMemContent, setEditMemContent] = useState("");
  const [docQuery, setDocQuery] = useState("");
  const [docHits, setDocHits] = useState<Array<{ path: string; title: string; score: number; excerpt: string }>>([]);
  const [docContent, setDocContent] = useState<{ title: string; content: string } | null>(null);

  const request = useRef(0);
  const [docStatus, setDocStatus] = useState("");
  useEffect(() => { setNudgeTarget(null); setNudgeText(""); }, [activeReqId]);

  /** A slower read must never replace results for a newer query. */
  const runDocSearch = async () => {
    if (!docQuery.trim()) return;
    const token = ++request.current;
    setDocStatus("正在检索…");
    setDocContent(null);
    setDocHits([]);
    try {
      const res = await window.xAgent.orchestration.searchGodotDocs({ query: docQuery.trim(), limit: 8 });
      if (token !== request.current) return;
      setDocHits(res.hits);
      setDocStatus(res.hits.length ? "" : "未找到相关文档，请换个关键词。");
    } catch {
      if (token === request.current) setDocStatus("检索失败，请重试。");
    }
  };

  /** Keep the result list available when reading a document fails. */
  const openDoc = async (path: string) => {
    const token = ++request.current;
    setDocStatus("正在读取…");
    try {
      const res = await window.xAgent.orchestration.readGodotDoc(path);
      if (token !== request.current) return;
      setDocStatus(res.ok ? "" : res.error);
      if (res.ok) setDocContent({ title: res.title, content: res.content });
    } catch {
      if (token === request.current) setDocStatus("读取失败，请重试。");
    }
  };

  const filteredMemories = snapshot.memories.filter((m) =>
    memFilter === "all" ? true : m.tier === memFilter,
  );

  return (
    <aside className="orch-pane orch-right" aria-label="团队与状态面板">
      <div className="orch-pane-header orch-pane-header-tabs">
        <div className="orch-underline-tabs" role="tablist" aria-label="右侧面板">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "team"}
            className={`orch-underline-tab ${tab === "team" ? "active" : ""}`}
            onClick={() => setTab("team")}
          >
            <Users size={13} /> 团队
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "health"}
            className={`orch-underline-tab ${tab === "health" ? "active" : ""}`}
            onClick={() => setTab("health")}
          >
            <Cpu size={13} /> 体检
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "memory"}
            className={`orch-underline-tab ${tab === "memory" ? "active" : ""}`}
            onClick={() => setTab("memory")}
          >
            <Brain size={13} /> 记忆
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "docs"}
            className={`orch-underline-tab ${tab === "docs" ? "active" : ""}`}
            onClick={() => setTab("docs")}
          >
            <BookOpen size={13} /> 文档
          </button>
        </div>
      </div>

      <div className="orch-scroll">
        {/* TAB 1: Team Presets & Members */}
        {tab === "team" && (
          <div key="team" className="orch-section-stack">
            <div className="orch-group">
              <div className="orch-group-label">角色预设</div>
              <div className="orch-select-wrap orch-select-wrap-full">
                <select
                  className="orch-select"
                  aria-label="团队角色预设"
                  disabled={busy || !snapshot.projectPath}
                  value={snapshot.team?.presetId ?? "single-tool-minimal"}
                  onChange={(e) => void onApplyPreset(e.target.value as TeamPresetId)}
                >
                  {snapshot.presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <ChevronDown size={13} className="orch-select-chevron" />
              </div>
            </div>

            {snapshot.members.length === 0 ? (
              <div className="orch-empty">选择工程后自动加载团队配置。</div>
            ) : (
              <div className="orch-group">
                <div className="orch-group-label">团队成员 · {snapshot.members.length}</div>
                <div className="orch-section-stack">
                  {snapshot.members.map((m) => (
                    <div key={m.roleId} className="orch-card orch-member-card">
                      <div className="orch-row-between">
                        <div className="orch-row">
                          <span
                            className={`orch-dot ${
                              m.state === "running"
                                ? "orch-dot-yellow orch-dot-pulse"
                                : m.state === "faulted" || m.state === "quota_exhausted"
                                  ? "orch-dot-red"
                                  : m.state === "idle"
                                    ? "orch-dot-green"
                                    : "orch-dot-blue"
                            }`}
                          />
                          <span className="orch-label-strong">{m.name}</span>
                          {snapshot.team?.leadRoleId === m.roleId && (
                            <span className="orch-chip orch-chip-purple">负责人</span>
                          )}
                        </div>
                        <span
                          className={`orch-member-status ${
                            m.state === "running"
                              ? "orch-member-status-running"
                              : m.state === "faulted" || m.state === "quota_exhausted"
                                ? "orch-member-status-error"
                                : ""
                          }`}
                        >
                          {MEMBER_STATE_LABELS[m.state] ?? m.state}
                        </span>
                      </div>

                      <div className="orch-row">
                        <div className="orch-select-wrap orch-select-wrap-flex">
                          <select
                            className="orch-select orch-select-sm orch-select-subtle"
                            aria-label={`${m.name} 外部 Agent`}
                            disabled={busy}
                            value={m.toolId}
                            onChange={(e) => void onSwapAgent(m.roleId, e.target.value as AgentToolId)}
                          >
                            <option value="codex">Codex (App Server)</option>
                            <option value="claude">Claude Code (CLI)</option>
                            <option value="dsh">DeepSeek Harness (ACP)</option>
                            <option value="simulator">离线模拟器</option>
                          </select>
                          <ChevronDown size={12} className="orch-select-chevron" />
                        </div>

                        {m.state === "paused" ? (
                          <button
                            type="button"
                            className="orch-btn orch-btn-ghost orch-btn-icon"
                            disabled={busy}
                            onClick={() => void onResumeMember(m.roleId)}
                            title="恢复该成员"
                            aria-label="恢复该成员"
                          >
                            <Play size={12} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="orch-btn orch-btn-ghost orch-btn-icon"
                            disabled={busy}
                            onClick={() => void onPauseMember(m.roleId)}
                            title="暂停该成员"
                            aria-label="暂停该成员"
                          >
                            <Pause size={12} />
                          </button>
                        )}

                        <button
                          type="button"
                          className="orch-btn orch-btn-ghost orch-btn-sm"
                          disabled={busy || !activeReqId}
                          onClick={() => {
                            if (nudgeTarget !== m.roleId) setNudgeText("");
                            setNudgeTarget((cur) => (cur === m.roleId ? null : m.roleId));
                          }}
                          title="发送纠偏备注（同步抄送负责人）"
                        >
                          纠偏
                        </button>
                      </div>

                      {nudgeTarget === m.roleId && activeReqId && (
                        <div className="orch-row">
                          <input
                            className="orch-input orch-input-sm orch-flex-1"
                            placeholder="纠偏备注（自动抄送负责人）"
                            disabled={busy}
                            value={nudgeText}
                            onChange={(e) => setNudgeText(e.target.value)}
                          />
                          <button
                            type="button"
                            className="orch-btn orch-btn-primary orch-btn-icon"
                            disabled={busy || !nudgeText.trim()}
                            aria-label="发送纠偏"
                            onClick={async () => {
                              if (!await onNudgeMember(activeReqId, m.roleId, nudgeText.trim())) return;
                              setNudgeText("");
                              setNudgeTarget(null);
                            }}
                          >
                            <Send size={11} />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: Environment Health & Compliance Matrix */}
        {tab === "health" && (
          <div key="health" className="orch-section-stack">
            <button
              type="button"
              className="orch-btn orch-btn-primary"
              disabled={busy}
              title="零推理探测本机 CLI、Godot 与 SQLite"
              onClick={() => void onProbeEnv()}
            >
              <RefreshCw size={13} /> 运行环境体检
            </button>

            {!snapshot.environment ? (
              <div className="orch-empty">点击上方按钮检测本机工具与 Godot 运行时。</div>
            ) : (
              <>
                <div className="orch-card-subtle">
                  <div className="orch-label-strong">基础运行时</div>
                  <div className="orch-meta-row">
                    <span className="orch-chip orch-chip-green">SQLite · {snapshot.environment.sqliteMode}</span>
                    <span className={`orch-chip ${snapshot.environment.gitAvailable ? "orch-chip-green" : "orch-chip-red"}`}>
                      Git · {snapshot.environment.gitAvailable ? "就绪" : "缺失"}
                    </span>
                    <span className={`orch-chip ${snapshot.environment.godotAvailable ? "orch-chip-green" : "orch-chip-yellow"}`}>
                      Godot · {snapshot.environment.godotVersion ? snapshot.environment.godotVersion.slice(0, 12) : "未检测"}
                    </span>
                    <span className={`orch-chip ${snapshot.environment.ffmpegAvailable ? "orch-chip-green" : "orch-chip-yellow"}`}>
                      FFmpeg · {snapshot.environment.ffmpegAvailable ? "就绪" : "缺失"}
                    </span>
                    <span className={`orch-chip ${snapshot.environment.pwshAvailable ? "orch-chip-green" : "orch-chip-yellow"}`}>
                      pwsh · {snapshot.environment.pwshAvailable ? "就绪" : "缺失"}
                    </span>
                  </div>
                </div>

                {snapshot.environment.tools.map((t) => (
                  <div key={t.toolId} className="orch-card">
                    <div className="orch-row-between">
                      <span className="orch-label-strong">{t.toolId}</span>
                      <span
                        className={`orch-chip ${
                          t.installed && t.capabilities.handshake === "verified"
                            ? "orch-chip-green"
                            : "orch-chip-red"
                        }`}
                      >
                        {t.installed ? t.version ?? "已安装" : "未安装"}
                      </span>
                    </div>
                    <div className="orch-meta-row">
                      <span>协议 · {t.protocol}</span>
                      <span>握手 · {t.capabilities.handshake}</span>
                      <span>合规 · {t.complianceStatus}</span>
                    </div>
                    {t.error && <div className="orch-error-text">{t.error}</div>}
                  </div>
                ))}
              </>
            )}
          </div>
        )}

        {/* TAB 3: Three-Tier Memory */}
        {tab === "memory" && (
          <div key="memory" className="orch-section-stack">
            <div className="orch-tabs orch-tabs-full">
              {(["all", "personal", "project", "role"] as const).map((tier) => (
                <button
                  key={tier}
                  type="button"
                  className={`orch-tab ${memFilter === tier ? "active" : ""}`}
                  onClick={() => setMemFilter(tier)}
                >
                  {tier === "all" ? "全部" : tier === "personal" ? "个人" : tier === "project" ? "项目" : "角色"}
                </button>
              ))}
            </div>

            {filteredMemories.length === 0 ? (
              <div className="orch-empty">暂无长期记忆。</div>
            ) : (
              filteredMemories.map((mem) => (
                <div key={mem.id} className="orch-card">
                  <div className="orch-row-between">
                    <div className="orch-row">
                      <span className="orch-chip">{MEMORY_TIER_LABELS[mem.tier] ?? mem.tier}</span>
                      <span className={`orch-chip ${mem.status === "active" ? "orch-chip-green" : "orch-chip-yellow"}`}>
                        {MEMORY_STATUS_LABELS[mem.status] ?? mem.status}
                      </span>
                    </div>
                    <div className="orch-row">
                      <button
                        type="button"
                        className="orch-btn orch-btn-ghost orch-btn-icon"
                        disabled={busy}
                        onClick={() => {
                          setEditingMemId(mem.id);
                          setEditMemTitle(mem.title);
                          setEditMemContent(mem.content);
                        }}
                        title="编辑记忆"
                        aria-label="编辑记忆"
                      >
                        <Edit3 size={12} />
                      </button>
                      <button
                        type="button"
                        className="orch-btn orch-btn-ghost orch-btn-icon"
                        disabled={busy}
                        onClick={() => void onDeleteMemory(mem.id)}
                        title="删除记忆"
                        aria-label="删除记忆"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                  {editingMemId === mem.id ? (
                    <div className="orch-section-stack">
                      <input
                        className="orch-input orch-input-sm"
                        disabled={busy}
                        value={editMemTitle}
                        onChange={(e) => setEditMemTitle(e.target.value)}
                      />
                      <textarea
                        className="orch-textarea"
                        disabled={busy}
                        value={editMemContent}
                        onChange={(e) => setEditMemContent(e.target.value)}
                      />
                      <div className="orch-row-between">
                        <button
                          type="button"
                          className="orch-btn orch-btn-ghost orch-btn-sm"
                          onClick={() => setEditingMemId(null)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="orch-btn orch-btn-primary orch-btn-sm"
                          disabled={busy || !editMemTitle.trim()}
                          onClick={async () => {
                            if (!await onUpdateMemory(mem.id, editMemTitle.trim(), editMemContent.trim())) return;
                            setEditingMemId(null);
                          }}
                        >
                          保存
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="orch-label-strong">{mem.title}</div>
                      <div className="orch-muted">{mem.content}</div>
                    </>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 4: Godot 4.7 Knowledge Base */}
        {tab === "docs" && (
          <div key="docs" className="orch-section-stack">
            <div className="orch-row">
              <input
                className="orch-input orch-flex-1"
                placeholder="检索 Godot 4.7 文档..."
                value={docQuery}
                onChange={(e) => {
                  request.current++;
                  setDocQuery(e.target.value);
                  setDocStatus("");
                  setDocContent(null);
                  setDocHits([]);
                }}
                onKeyDown={(e) => {
                  if (!e.nativeEvent.isComposing && e.key === "Enter") void runDocSearch();
                }}
              />
              <button
                type="button"
                className="orch-btn orch-btn-primary orch-btn-icon"
                aria-label="检索文档" disabled={!docQuery.trim()}
                onClick={() => void runDocSearch()}
              >
                <Search size={13} />
              </button>
            </div>

            {docStatus && <div role="status" className="orch-empty-quiet">{docStatus}</div>}
            {docContent ? (
              <div className="orch-card">
                <div className="orch-row-between">
                  <span className="orch-label-strong orch-truncate">{docContent.title}</span>
                  <button
                    type="button"
                    className="orch-btn orch-btn-ghost orch-btn-sm"
                    onClick={() => setDocContent(null)}
                  >
                    返回
                  </button>
                </div>
                <div className="orch-code-box">{docContent.content}</div>
              </div>
            ) : docHits.length === 0 ? (
              !docStatus && <div className="orch-empty">输入节点、GDScript 或渲染关键词检索内置文档。</div>
            ) : (
              <div className="orch-group">
                {docHits.map((h) => (
                  <button
                    key={h.path}
                    type="button"
                    className="orch-req-item"
                    onClick={() => void openDoc(h.path)}
                  >
                    <div className="orch-req-title">{h.title}</div>
                    <div className="orch-doc-excerpt">{h.excerpt}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
