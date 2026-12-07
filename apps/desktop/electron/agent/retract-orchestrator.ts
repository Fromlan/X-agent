/**
 * 撤回撤销 pipeline: abort → scan → navigate → restore → prune.
 * Trackers stay deep leaves; this module owns ordering + warning merge.
 */
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type {
  RetractOptions,
  RetractPreview,
  RetractResult,
} from "../../shared/ipc";
import { extractMessageText } from "../../shared/transcript";
import { restoreEditedDeepSeekDocuments } from "../../shared/deepseek-documents";
import { CompositeRestoreSource } from "./restore-source";
import type { RetractOrchestratorHost } from "./host-interfaces";

export type RetractSessionBundle = {
  session: AgentSession;
};

// RetractOrchestratorHost 类型从 ./host-interfaces 导入 (issue #59 主题 A 收口).
// 本地不再手抄, 与新 4 interface (ResourceState/EventBus/CwdOps/RuntimeState)
// 的 Pick<> 组合保持单一源.

export type ResolvedUserEntry =
  | { ok: true; entryId: string; editorText: string }
  | { ok: false; error: string };

export function resolveUserEntryId(
  bundle: RetractSessionBundle | null,
  entryId: string,
): ResolvedUserEntry {
  if (!bundle) return { ok: false, error: "尚未打开项目" };
  const sm = bundle.session.sessionManager;
  const entry = sm.getEntry(entryId);
  if (!entry) return { ok: false, error: "找不到该消息" };
  if (entry.type !== "message") {
    return { ok: false, error: "只能从用户消息撤回" };
  }
  const msg = (entry as { message?: { role?: string; content?: unknown } })
    .message;
  if (!msg || msg.role !== "user") {
    return { ok: false, error: "只能从用户消息撤回" };
  }
  const editorText = extractMessageText(msg);
  if (!editorText) return { ok: false, error: "用户消息为空" };
  // Pi retains abandoned branches in getEntry(). A stale dialog must never
  // navigate back to one of them or restore its files over the current branch.
  if (!sm.getBranch().some((item) => item.id === entryId)) {
    return { ok: false, error: "这条消息已不在当前对话中，请重新选择。" };
  }
  return { ok: true, entryId, editorText };
}

export class RetractOrchestrator {
  private restoring = false;

  /** Exclude new prompts while navigation or file restoration is in flight. */
  get isRestoring(): boolean { return this.restoring; }

  constructor(private readonly getHost: () => RetractOrchestratorHost) {}

  private host(): RetractOrchestratorHost {
    return this.getHost();
  }

  resolveUserEntryId(entryId: string): ResolvedUserEntry {
    return resolveUserEntryId(this.host().getBundle(), entryId);
  }

  async preview(entryId: string): Promise<RetractPreview> {
    const h = this.host();
    const resolved = this.resolveUserEntryId(entryId);
    if (!resolved.ok) {
      return {
        ok: false,
        error: resolved.error,
        restorablePaths: [],
        unrestorablePaths: [],
        hasBash: false,
        hasGodot: false,
        warnings: [],
        restoreMode: "none",
        shadowAvailable: h.shadowCheckpoints.enabledShadow,
      };
    }
    const sm = h.getBundle()!.session.sessionManager;
    const sources = new CompositeRestoreSource([h.shadowCheckpoints, h.fileTracker]);
    const scan = sources.scan(sm, resolved.entryId);
    const preview = await sources.preview(sm, resolved.entryId, scan);

    if (preview.mode === "shadow") {
      return {
        ok: true,
        editorText: resolved.editorText,
        restorablePaths: preview.restorablePaths,
        unrestorablePaths: [],
        hasBash: preview.hasBash,
        hasGodot: preview.hasGodot,
        warnings: preview.warnings,
        restoreMode: "shadow",
        shadowAvailable: true,
        ...(preview.diffText !== undefined ? { diffText: preview.diffText } : {}),
        ...(preview.diffTruncated !== undefined
          ? { diffTruncated: preview.diffTruncated }
          : {}),
      };
    }

    return {
      ok: true,
      editorText: resolved.editorText,
      restorablePaths: preview.restorablePaths,
      unrestorablePaths: preview.unrestorablePaths,
      hasBash: preview.hasBash,
      hasGodot: preview.hasGodot,
      warnings: preview.warnings,
      restoreMode: preview.mode === "none" ? "none" : "baseline",
      shadowAvailable: h.shadowCheckpoints.enabledShadow,
      ...(preview.diffText !== undefined ? { diffText: preview.diffText } : {}),
      ...(preview.diffTruncated !== undefined
        ? { diffTruncated: preview.diffTruncated }
        : {}),
    };
  }

  /**
   * 关键时序：
   *   1. abort 当前流（若有）。
   *   2. 只读 scan 即将废弃的 segment（不写盘）；navigate 取消时无需回滚。
   *   3. navigateTree；若 cancelled 则直接返回。
   *   4. navigate 成功后优先 Shadow checkout；否则按预扫路径 restorePaths。
   *   5. dropBaselines · persistDirty · 清空 activeUserEntryId · history replace。
   */
  async retract(
    entryId: string,
    options?: RetractOptions,
  ): Promise<RetractResult> {
    const h = this.host();
    const bundle = h.getBundle();
    if (!bundle) return { ok: false, error: "尚未打开项目" };
    // 竞态硬闸：prompt 正处于 prepare→session.prompt 过渡窗口时拒绝撤回。
    // （该窗口内 isStreaming 仍为 false，abort 会空转，navigateTree 会与新
    //   一轮 prompt 交错；pendingPreSha 也可能被错绑。）
    if (h.isPromptPreparing()) {
      return { ok: false, error: "消息发送中，请稍后再试" };
    }
    if (this.restoring) return { ok: false, error: "正在撤回，请稍后再试。" };
    const resolved = resolveUserEntryId(bundle, entryId);
    if (!resolved.ok) return { ok: false, error: resolved.error };

    const { session } = bundle;
    this.restoring = true;
    try {
      if (session.isStreaming) {
        await session.abort();
        if (h.getBundle()?.session !== session) return { ok: false, error: "会话已切换" };
        // Settlement runs auto-maintenance on the same replacement queue.
        // Waiting inside runReplaceExclusive would deadlock.
        await h.waitForSettlement();
        if (h.getBundle()?.session !== session) return { ok: false, error: "会话已切换" };
        if (!session.isStreaming) h.setStatus("idle");
      }

      return await h.runReplaceExclusive(async () => {
        if (h.getBundle()?.session !== session) return { ok: false, error: "会话已切换" };
        if (h.isPromptPreparing() || session.isStreaming) {
          return { ok: false, error: "会话忙，请稍后再试。" };
        }
        // A queued operation or abort-triggered maintenance may have changed the branch.
        const current = resolveUserEntryId(bundle, entryId);
        if (!current.ok) return current;
        return this.restoreUnderLock(h, session, current, options?.undoFiles !== false);
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (h.getBundle()?.session === session) h.setStatus("error", message);
      return { ok: false, error: message };
    } finally {
      this.restoring = false;
    }
  }

  /** Keep shared file trackers bound to the same workspace through navigation and disk restore. */
  private async restoreUnderLock(
    h: RetractOrchestratorHost,
    session: AgentSession,
    resolved: Extract<ResolvedUserEntry, { ok: true }>,
    undoFiles: boolean,
  ): Promise<RetractResult> {
    const sm = session.sessionManager;
    // 预扫必须在 navigate 之前：nav 后 abandoned write/edit 不在 active branch。
    // 这是撤回撤销的硬时序,集中在 CompositeRestoreSource.scan 一处文档化.
    // Goal budget rollback also needs abandoned user entry ids from this scan.
    const sources = new CompositeRestoreSource([h.shadowCheckpoints, h.fileTracker]);
    const pendingScan = sources.scan(sm, resolved.entryId);

    const nav = await session.navigateTree(resolved.entryId, {
      summarize: false,
    });
    if (h.getBundle()?.session !== session) return { ok: false, error: "会话已切换" };
    if (nav.cancelled) {
      return { ok: false, error: "撤回已取消" };
    }

    let restoreReport: RetractResult["restoreReport"];
    if (undoFiles) {
      const attempt = await sources.restore(sm, resolved.entryId, pendingScan);
      if (h.getBundle()?.session !== session) return { ok: false, error: "会话已切换" };
      restoreReport = attempt.report;
      h.fileTracker.dropBaselinesForTurns(pendingScan.userEntryIds);
      h.fileTracker.persistDirty(sm);
    } else {
      // B10: 不做磁盘还原，但仍清理基线 / 检查点元数据并持久化，
      // 避免被废弃 turn 的字节快照随后续 turn_end 反复全量落盘。
      h.fileTracker.dropBaselinesForTurns(pendingScan.userEntryIds);
      h.fileTracker.persistDirty(sm);
      h.shadowCheckpoints.pruneAbandonedTurns(
        resolved.entryId,
        pendingScan.userEntryIds,
      );
      h.shadowCheckpoints.persistDirty(sm);
    }

    // 撤回后旧 leaf 不再属于 active branch；下一次 user_message 事件再赋新 id。
    // 同时丢弃未绑定的 pending pre SHA，避免旧 pre 复活到新 turn。
    h.fileTracker.setActiveUserEntryId(null);
    h.shadowCheckpoints.discardPendingPre();
    h.pruneToolDetailsToBranch();
    h.emitHistoryReplace();
    h.emitUsageUpdate();
    h.setStatus("idle");
    h.onRetractSuccess?.(pendingScan.userEntryIds);

    return {
      ok: true,
      editorText: nav.editorText ?? resolved.editorText,
      restoreReport,
    };
  }

  async editAndResend(
    entryId: string,
    text: string,
    options?: RetractOptions,
  ): Promise<RetractResult> {
    const h = this.host();
    const bundle = h.getBundle();
    const resolved = resolveUserEntryId(bundle, entryId);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    const trimmed = restoreEditedDeepSeekDocuments(resolved.editorText, text).trim();
    if (!trimmed) return { ok: false, error: "消息不能为空" };

    const retract = await this.retract(entryId, options);
    if (!retract.ok) return retract;

    if (h.getBundle() !== bundle) return { ...retract, ok: false, error: "会话已切换", editorText: trimmed };
    const prompted = await h.prompt(trimmed);
    if (!prompted.ok) {
      return {
        ok: false,
        error: prompted.error,
        editorText: retract.editorText,
        restoreReport: retract.restoreReport,
      };
    }
    return retract;
  }

  async regenerate(
    entryId: string,
    options?: RetractOptions,
  ): Promise<RetractResult> {
    const h = this.host();
    const bundle = h.getBundle();
    const resolved = resolveUserEntryId(bundle, entryId);
    if (!resolved.ok) return { ok: false, error: resolved.error };

    const retract = await this.retract(entryId, options);
    if (!retract.ok) return retract;

    const text = (retract.editorText ?? resolved.editorText).trim();
    if (!text) return { ok: false, error: "用户消息为空" };

    if (h.getBundle() !== bundle) return { ...retract, ok: false, error: "会话已切换", editorText: text };
    const prompted = await h.prompt(text);
    if (!prompted.ok) {
      return {
        ok: false,
        error: prompted.error,
        editorText: text,
        restoreReport: retract.restoreReport,
      };
    }
    return { ...retract, editorText: text };
  }
}
