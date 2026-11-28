import { MockLanguageModelV4 } from "ai/test";
import { Usage } from "@openai/agents";
import { REPLY } from "./mocks.mjs";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const call = (id, name, input) => ({ type: "tool-call", toolCallId: id, toolName: name, input: JSON.stringify(input) });

/** A scripted AI SDK model: read the thread, write the reply, stop. */
export function scriptedAiModel() {
  return new MockLanguageModelV4({
    doGenerate: [
      { content: [call("c1", "get_thread", { thread_id: "th_1" })], finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] },
      { content: [call("c2", "reply_to_thread", { thread_id: "th_1", email_id: "em_1", text: REPLY })], finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [] },
      { content: [{ type: "text", text: "Drafted a reply." }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] },
    ],
  });
}

/** A scripted OpenAI Agents SDK model with the same three turns. */
export function scriptedAgentsModel() {
  const turns = [
    [{ type: "function_call", callId: "c1", name: "get_thread", arguments: JSON.stringify({ thread_id: "th_1" }), status: "completed" }],
    [{ type: "function_call", callId: "c2", name: "reply_to_thread", arguments: JSON.stringify({ thread_id: "th_1", email_id: "em_1", text: REPLY, html: null }), status: "completed" }],
    [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Drafted a reply." }] }],
  ];
  const requests = [];
  return {
    requests,
    async getResponse(request) {
      requests.push(request);
      return { usage: new Usage(), output: turns.shift() ?? turns.at(-1), responseId: `r${requests.length}` };
    },
    async *getStreamedResponse() {
      throw new Error("not used");
    },
  };
}
