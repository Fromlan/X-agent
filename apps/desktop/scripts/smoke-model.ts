/** Shared opt-in live model probe. Keep provider credentials out of fixtures and subprocesses. */
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  getAgentDir,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { homedir } from "node:os";

const agentDir = getAgentDir();
const authPath = join(homedir(), ".pi", "agent", "auth.json");
const modelsPath = join(homedir(), ".pi", "agent", "models.json");

// A one-shot DeepSeek key must never follow a custom provider URL from models.json.
const ephemeralKey = process.env.X_AGENT_SMOKE_DEEPSEEK_KEY;
delete process.env.X_AGENT_SMOKE_DEEPSEEK_KEY;
const modelRuntime = await ModelRuntime.create({ authPath, modelsPath: ephemeralKey ? null : modelsPath });
if (ephemeralKey) await modelRuntime.setRuntimeApiKey("deepseek", ephemeralKey);
const available = await modelRuntime.getAvailable(ephemeralKey ? "deepseek" : undefined);
const requested = process.env.X_AGENT_SMOKE_MODEL;
const preferred = requested
  ? available.find((model) => `${model.provider}/${model.id}` === requested)
  : available[0];
if (!preferred) throw new Error("没有可用于冒烟测试的模型，请检查 Pi 认证和 X_AGENT_SMOKE_MODEL。");
if (ephemeralKey && (preferred.provider !== "deepseek" || new URL(preferred.baseUrl).origin !== "https://api.deepseek.com")) {
  throw new Error("临时认证仅限 DeepSeek 官方服务。");
}

/** Check the real provider, tool result and final answer without loading local project instructions. */
export async function verifyModel(cwd: string, prompt: string, expected?: string, tool?: ToolDefinition): Promise<void> {
  const name = tool?.name ?? "ls";
  const loader = new DefaultResourceLoader({
    cwd, agentDir, noExtensions: true, noSkills: true, noPromptTemplates: true,
    noThemes: true, noContextFiles: true,
  });
  await loader.reload();

  const { session } = await createAgentSession({
    cwd,
    agentDir,
    resourceLoader: loader,
    modelRuntime,
    model: preferred,
    sessionManager: SessionManager.inMemory(cwd),
    tools: [name],
    customTools: tool ? [tool] : [],
  });

  console.log("sessionId:", session.sessionId);
  console.log("model:", session.model ? `${session.model.provider}/${session.model.id}` : null);

  let toolSucceeded = false;
  let answer = "";
  let failure = "";
  const unsub = session.subscribe((event) => {
    if (event.type === "tool_execution_end" && event.toolName === name && !event.isError) {
      toolSucceeded = true;
    }
    if (event.type === "message_end" && event.message.role === "assistant") {
      const { stopReason, content, errorMessage } = event.message;
      answer = content.map((item) => item.type === "text" ? item.text : "").join("").trim();
      // Provider errors may include request data. Log only the status and category.
      const status = errorMessage?.match(/\b[45]\d\d\b/)?.[0];
      failure = stopReason === "stop" ? "" : [stopReason, status].filter(Boolean).join(" ");
    }
  });

  try {
    await session.prompt(prompt);
    if (failure) throw new Error(`模型未正常完成请求（${failure}）`);
    if (!toolSucceeded || !answer || (expected && !answer.includes(expected))) {
      throw new Error(`模型未成功调用 ${name} 并返回预期结果。`);
    }
    console.log(`smoke: ok (${name} + final answer)`);
  } finally {
    unsub();
    session.dispose();
  }
}
