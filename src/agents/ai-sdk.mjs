import { generateText, stepCountIs } from "ai";
import { smtpfastTools } from "@smtpfast/sdk/ai";
import { INSTRUCTIONS, task } from "./prompt.mjs";

/** The agent on the Vercel AI SDK. `model` defaults to OpenAI's OPENAI_MODEL (gpt-5-mini). */
export async function runAgent({ client, inboxId, threadId, emailId, model }) {
  if (!model) {
    const { openai } = await import("@ai-sdk/openai");
    model = openai(process.env.OPENAI_MODEL || "gpt-5-mini");
  }
  // Only the two tools this job needs; reply_to_thread writes drafts.
  const tools = smtpfastTools(client, { inbox: inboxId, tools: ["get_thread", "reply_to_thread"] });
  const result = await generateText({
    model,
    tools,
    system: INSTRUCTIONS,
    prompt: task({ threadId, emailId }),
    stopWhen: stepCountIs(4),
    // Keep customer email out of the provider's stored responses. It also makes
    // the AI SDK send each step in full instead of by stored item id, which
    // zero-data-retention accounts and OpenAI-compatible hosts need.
    providerOptions: { openai: { store: false } },
  });
  const outputs = result.steps.flatMap((s) => s.toolResults).filter((r) => r.toolName === "reply_to_thread").map((r) => r.output);
  return pick(outputs, result.text);
}

export function pick(outputs, summary) {
  const draft = outputs.find((o) => o?.ok && o.status === "draft");
  const failed = outputs.find((o) => o && o.ok === false);
  return { draft, error: draft ? undefined : failed?.error?.message, summary };
}
