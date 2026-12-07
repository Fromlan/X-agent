/**
 * Top-level X-agent 2.0 multi-agent workbench composing Sidebar, Center, and Right panels.
 */
import { useEffect, useState } from "react";
import type { OrchestrationSnapshot } from "@shared/orchestration";
import { OrchSidebar } from "./OrchSidebar";
import { OrchCenterPanel } from "./OrchCenterPanel";
import { OrchRightPanel } from "./OrchRightPanel";

interface Props {
  snapshot: OrchestrationSnapshot;
  busy: boolean;
  notice: { kind: "info" | "error"; text: string } | null;
  onClearNotice: () => void;
  onReturnToLegacy?: () => void;
  onOpenSettings?: () => void;
  runAction: <T>(fn: () => Promise<T>, successNotice?: string) => Promise<T | undefined>;
}

export function OrchestrationWorkbench({
  snapshot,
  busy,
  notice,
  onClearNotice,
  onReturnToLegacy,
  onOpenSettings,
  runAction,
}: Props) {
  const [selectedReqId, setSelectedReqId] = useState<string | null>(
    snapshot.activeRequirementId ?? snapshot.requirements[0]?.id ?? null,
  );

  useEffect(() => {
    if (
      !selectedReqId ||
      !snapshot.requirements.some((r) => r.id === selectedReqId)
    ) {
      setSelectedReqId(snapshot.activeRequirementId ?? snapshot.requirements[0]?.id ?? null);
    }
  }, [snapshot.activeRequirementId, snapshot.requirements, selectedReqId]);

  const selectedReq =
    snapshot.requirements.find((r) => r.id === selectedReqId) ?? null;

  return (
    <div className="orch-shell" data-testid="x-agent-2-workbench">
      <OrchSidebar
        snapshot={snapshot}
        selectedReqId={selectedReqId}
        busy={busy}
        onSelectReq={setSelectedReqId}
        onPickProject={() => void runAction(() => window.xAgent.orchestration.pickProject())}
        onEnqueue={async (title, description, profile) => {
          const res = await runAction(
            () => window.xAgent.orchestration.enqueueRequirement({ title, description, profile }),
            `已入队「${title}」`,
          );
          if (res?.requirement) setSelectedReqId(res.requirement.id);
        }}
        onHotfix={async (title, description) => {
          const res = await runAction(
            () => window.xAgent.orchestration.shelveForHotfix({ title, description }),
            `已启动紧急热修「${title}」`,
          );
          if (res?.hotfix) setSelectedReqId(res.hotfix.id);
        }}
        onResumeShelved={async (id) => {
          await runAction(
            () => window.xAgent.orchestration.resumeShelved(id),
            "已恢复搁置需求",
          );
        }}
        onEnablePreResearch={async (id) => {
          await runAction(
            () => window.xAgent.orchestration.enablePreResearch(id),
            "已开启只读预调研",
          );
        }}
        onReturnToLegacy={onReturnToLegacy}
        onOpenSettings={onOpenSettings}
      />

      <OrchCenterPanel
        snapshot={snapshot}
        requirement={selectedReq}
        busy={busy}
        notice={notice}
        onClearNotice={onClearNotice}
        onResumeRestart={async () => {
          await runAction(() => window.xAgent.orchestration.resumeAfterRestart(), "已恢复调度现场");
        }}
        onResolveBreaker={async (reqId, action) => {
          await runAction(
            () => window.xAgent.orchestration.resolveCircuitBreaker({ requirementId: reqId, action }),
            action === "continue" ? "已解除熔断并继续" : "已中止需求",
          );
        }}
        onDecideApproval={async (approvalId, approved, decidedBy) => {
          await runAction(
            () => window.xAgent.orchestration.decideApproval({ approvalId, approved, decidedBy }),
            approved ? "已批准权限请求" : "已拒绝权限请求",
          );
        }}
        onSendDirective={async (reqId, content) => {
          await runAction(() =>
            window.xAgent.orchestration.sendLeadDirective({ requirementId: reqId, content }),
          );
        }}
        onRunLeadTurn={async (reqId, instruction) => {
          await runAction(
            () => window.xAgent.orchestration.runLeadTurn({ requirementId: reqId, instruction }),
            "负责人已推进当前阶段",
          );
        }}
        onSelectDesign={async (reqId, optionId) => {
          await runAction(
            () => window.xAgent.orchestration.selectDesignOption({ requirementId: reqId, optionId }),
            "已选定设计方案",
          );
        }}
        onApprovePlan={async (reqId, planVersion) => {
          await runAction(
            () => window.xAgent.orchestration.approvePlan({ requirementId: reqId, planVersion }),
            `已批准计划 v${planVersion}`,
          );
        }}
        onCoreChange={async (reqId, newDescription) => {
          await runAction(
            () => window.xAgent.orchestration.requestCoreChange({ requirementId: reqId, newDescription }),
            "已撤销旧计划并重开调研",
          );
        }}
        onDispatchTasks={async (reqId) => {
          await runAction(
            () => window.xAgent.orchestration.dispatchReadyTasks(reqId),
            "已派发就绪任务",
          );
        }}
        onRunVerification={async (reqId, level, scenePath, requireVideo) => {
          await runAction(() =>
            window.xAgent.orchestration.runVerification({
              requirementId: reqId,
              level,
              scenePath,
              requireVideo,
            }),
          );
        }}
        onDeliver={async (reqId, summary) => {
          await runAction(
            () => window.xAgent.orchestration.deliverCandidate({ requirementId: reqId, summary }),
            "已建立检查点并交付",
          );
        }}
        onRestoreDelivery={async (reqId, deliveryVersion) => {
          await runAction(
            () => window.xAgent.orchestration.restoreDelivery({ requirementId: reqId, deliveryVersion }),
            `已恢复交付 v${deliveryVersion} 前状态`,
          );
        }}
        onRework={async (reqId, feedback) => {
          await runAction(
            () => window.xAgent.orchestration.requestInScopeRework({ requirementId: reqId, feedback }),
            "已转回原范围返工",
          );
        }}
        onConfirmComplete={async (reqId, deliveryVersion) => {
          await runAction(
            () => window.xAgent.orchestration.confirmDelivery({ requirementId: reqId, deliveryVersion }),
            "已确认完成并归档",
          );
        }}
        onExportDiagnostics={async () => {
          const res = await runAction(() => window.xAgent.orchestration.exportDiagnostics());
          if (res?.ok && res.path) {
            await runAction(async () => res, `已导出诊断包：${res.path}`);
          }
        }}
      />

      <OrchRightPanel
        snapshot={snapshot}
        activeReqId={selectedReq?.id ?? null}
        busy={busy}
        onApplyPreset={async (presetId) => {
          if (!snapshot.projectPath) return;
          await runAction(
            () => window.xAgent.orchestration.applyTeamPreset({ projectPath: snapshot.projectPath!, presetId }),
            "已应用角色预设模板",
          );
        }}
        onSwapAgent={async (roleId, newToolId) => {
          if (!snapshot.projectPath) return;
          await runAction(
            () =>
              window.xAgent.orchestration.swapRoleAgent({
                projectPath: snapshot.projectPath!,
                roleId,
                newToolId,
              }),
            `已将角色 ${roleId} 切换为 ${newToolId}`,
          );
        }}
        onPauseMember={async (roleId) => {
          await runAction(() => window.xAgent.orchestration.pauseMember(roleId), `已暂停成员 ${roleId}`);
        }}
        onResumeMember={async (roleId) => {
          await runAction(() => window.xAgent.orchestration.resumeMember(roleId), `已恢复成员 ${roleId}`);
        }}
        onNudgeMember={async (reqId, targetRoleId, note) => {
          await runAction(
            () => window.xAgent.orchestration.nudgeMember({ requirementId: reqId, targetRoleId, note }),
            `已发送纠偏至 ${targetRoleId}`,
          );
        }}
        onProbeEnv={async () => {
          await runAction(() => window.xAgent.orchestration.probeEnvironment(true), "环境体检完成");
        }}
        onUpdateMemory={async (id, title, content) => {
          await runAction(
            () => window.xAgent.orchestration.updateMemory({ id, title, content }),
            "已更新长期记忆",
          );
        }}
        onDeleteMemory={async (id) => {
          await runAction(() => window.xAgent.orchestration.deleteMemory(id), "已删除长期记忆");
        }}
      />
    </div>
  );
}
