import { Agent, run } from "@openai/agents";
import { smtpfastTools } from "@smtpfast/sdk/openai-agents";
import { INSTRUCTIONS, task } from "./prompt.mjs";
import { pick } from "./ai-sdk.mjs";

/** The agent on the OpenAI Agents SDK. `model` defaults to OPENAI_MODEL (gpt-5-mini). */
export async function runAgent({ client, inboxId, threadId, emailId, model }) {
  const agent = new Agent({
    name: "Support drafts",
    instructions: INSTRUCTIONS,
    model: model ?? (process.env.OPENAI_MODEL || "gpt-5-mini"),
    tools: smtpfastTools(client, { inbox: inboxId, tools: ["get_thread", "reply_to_thread"] }),
  });
  const result = await run(agent, task({ threadId, emailId }), { maxTurns: 4 });
  const outputs = result.newItems
    .filter((item) => item.type === "tool_call_output_item" && item.rawItem?.name === "reply_to_thread")
    .map((item) => parse(item.output));
  return pick(outputs, result.finalOutput);
}

function parse(output) {
  try {
    return typeof output === "string" ? JSON.parse(output) : output;
  } catch {
    return undefined;
  }
}
