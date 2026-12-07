/**
 * Structured team discussion router with dual anti-loop guardrails (X-agent 2.0 §3):
 *   1) Wakes ONLY roles explicitly listed in structured `mentions[]` (never regex-parsing
 *      GDScript `@export` / `@onready` / `@tool` text).
 *   2) Lead-opened topics enforce a hard 5-round maximum (round 6 is blocked -> Lead ruling).
 *   3) Peer-to-peer mentions enforce a 3-hop / 4-message ceiling + A->B->A loop detection,
 *      auto-escalating to the Lead role.
 */
import { randomUUID } from "node:crypto";
import type {
  DiscussionMessage,
  TeamPostMessageInput,
} from "../../shared/orchestration";

export const MAX_TOPIC_ROUNDS = 5;
export const MAX_PEER_HOPS = 3;
export const MAX_PEER_THREAD_MESSAGES = 4;

export type DiscussionRouteResult = {
  ok: boolean;
  message?: DiscussionMessage;
  wokenRoles: string[];
  autoEscalatedToLead: boolean;
  requiresLeadRuling: boolean;
  error?: string;
};

/**
 * Route a structured MCP team message against existing requirement discussions.
 * Pure deterministic function so tests and main runtime share exact invariants.
 */
export function routeTeamMessage(input: {
  requirementId: string;
  senderRoleId: string;
  senderKind: "user" | "agent" | "system";
  leadRoleId: string;
  validRoleIds: ReadonlySet<string>;
  existingMessages: readonly DiscussionMessage[];
  payload: TeamPostMessageInput;
  traceId: string;
  causationId?: string;
}): DiscussionRouteResult {
  const {
    requirementId,
    senderRoleId,
    senderKind,
    leadRoleId,
    validRoleIds,
    existingMessages,
    payload,
    traceId,
    causationId,
  } = input;

  const mentions = payload.mentions.filter((r) => validRoleIds.has(r) && r !== senderRoleId);
  let topicId = payload.topicId;
  let round: number | undefined;
  let hopCount: number | undefined;
  let autoEscalatedToLead = false;
  let requiresLeadRuling = false;

  // 1) Topic discussion round tracking (max 5 rounds)
  if (payload.intent === "topic_open") {
    if (senderKind === "agent" && senderRoleId !== leadRoleId) {
      return {
        ok: false,
        wokenRoles: [],
        autoEscalatedToLead: false,
        requiresLeadRuling: false,
        error: "只有负责人可发起正式议题讨论（topic_open）。",
      };
    }
    topicId = topicId ?? `topic-${randomUUID().slice(0, 8)}`;
    round = 1;
  } else if (payload.intent === "topic_reply" && topicId) {
    const topicMsgs = existingMessages.filter((m) => m.topicId === topicId);
    const opened = topicMsgs.find((m) => m.intent === "topic_open");
    const expectedResponders = Math.max(1, opened?.mentions.length ?? 1);
    const repliesSoFar = topicMsgs.filter((m) => m.intent === "topic_reply").length;
    const completedRounds = Math.floor(repliesSoFar / expectedResponders);
    const nextRound = completedRounds + 1;

    if (nextRound > MAX_TOPIC_ROUNDS) {
      return {
        ok: false,
        wokenRoles: [leadRoleId],
        autoEscalatedToLead: true,
        requiresLeadRuling: true,
        error: `议题 ${topicId} 已达最大 ${MAX_TOPIC_ROUNDS} 轮讨论上限，禁止触发第 ${nextRound} 轮；已交由负责人裁决。`,
      };
    }
    round = nextRound;
    if (repliesSoFar + 1 >= MAX_TOPIC_ROUNDS * expectedResponders) {
      requiresLeadRuling = true;
    }
  }

  // 2) Peer-to-peer mention hop cap + A->B->A loop detection
  if (payload.intent === "peer_question" || payload.intent === "peer_reply") {
    topicId = topicId ?? `peer-${randomUUID().slice(0, 8)}`;
    const threadMsgs = existingMessages.filter((m) => m.topicId === topicId);
    hopCount = threadMsgs.length;

    const priorSenders = threadMsgs.map((m) => m.senderRoleId);
    const isPingPongLoop =
      threadMsgs.length >= 2 &&
      priorSenders[priorSenders.length - 2] === senderRoleId &&
      mentions.includes(priorSenders[priorSenders.length - 1]!);

    if (hopCount >= MAX_PEER_HOPS || threadMsgs.length + 1 >= MAX_PEER_THREAD_MESSAGES || isPingPongLoop) {
      autoEscalatedToLead = true;
      if (!mentions.includes(leadRoleId) && senderRoleId !== leadRoleId) {
        mentions.push(leadRoleId);
      }
    }
  }

  // 3) Escalations or joint diagnosis MUST notify Lead
  if (
    (payload.intent === "escalation" || payload.intent === "joint_diagnosis") &&
    senderRoleId !== leadRoleId &&
    !mentions.includes(leadRoleId)
  ) {
    mentions.push(leadRoleId);
  }

  // 4) Only explicitly mentioned roles are woken (broadcast never triggers whole team)
  const wokenRoles =
    payload.intent === "status_update"
      ? []
      : requiresLeadRuling && !mentions.includes(leadRoleId)
        ? [...mentions, leadRoleId]
        : [...mentions];

  const message: DiscussionMessage = {
    id: `msg-${randomUUID().slice(0, 10)}`,
    requirementId,
    topicId,
    round,
    hopCount,
    senderRoleId,
    senderKind,
    mentions,
    intent: autoEscalatedToLead && payload.intent === "peer_reply" ? "escalation" : payload.intent,
    summary: autoEscalatedToLead
      ? `[已自动升级负责人] ${payload.summary}`
      : payload.summary,
    body: payload.body,
    refs: payload.refs,
    createdAt: new Date().toISOString(),
    traceId,
    causationId,
  };

  return {
    ok: true,
    message,
    wokenRoles,
    autoEscalatedToLead,
    requiresLeadRuling,
  };
}
