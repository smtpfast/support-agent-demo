import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { setTracingDisabled } from "@openai/agents";
import { handleEvent, skipReason, verdictProblem } from "../src/handle.mjs";
import { webhookHandler } from "../src/webhook.mjs";
import { runAgent as runAiSdk } from "../src/agents/ai-sdk.mjs";
import { runAgent as runOpenAIAgents } from "../src/agents/openai-agents.mjs";
import { INBOX, MESSAGE, REPLY, event, mockSMTPfast } from "./mocks.mjs";
import { scriptedAgentsModel, scriptedAiModel } from "./models.mjs";

setTracingDisabled(true);
const quiet = () => {};

for (const [name, run, makeModel] of [
  ["Vercel AI SDK", runAiSdk, scriptedAiModel],
  ["OpenAI Agents SDK", runOpenAIAgents, scriptedAgentsModel],
]) {
  test(`${name}: a received email becomes a reply draft for a person to send`, async () => {
    const { client, calls } = mockSMTPfast();
    const lines = [];
    const model = makeModel();
    const result = await handleEvent(event(), {
      client,
      runAgent: (args) => run({ ...args, model }),
      log: (line) => lines.push(line),
    });
    assert.equal(result.status, "drafted");
    assert.equal(result.draft.draft_id, "dr_1");
    const post = calls.find((c) => c.method === "POST");
    assert.equal(post.path, `/v1/inboxes/${INBOX}/drafts`);
    assert.deepEqual(post.body.to, ["ada@example.org"]);
    assert.equal(post.body.thread_id, "th_1");
    assert.equal(post.body.reply_to_email_id, "em_1");
    assert.equal(post.body.text, REPLY);
    // Nothing was sent: no call to a send or reply endpoint.
    assert.ok(!calls.some((c) => c.path === "/v1/emails" || c.path.endsWith("/reply") || c.path.endsWith("/send")));
    assert.match(lines.join("\n"), /review and send it: https:\/\/smtpfa\.st\/inbound/);
  });
}

test("the model only gets get_thread and reply_to_thread", async () => {
  const { client } = mockSMTPfast();
  const model = scriptedAiModel();
  await runAiSdk({ client, inboxId: INBOX, threadId: "th_1", emailId: "em_1", model });
  assert.deepEqual(model.doGenerateCalls[0].tools.map((t) => t.name).sort(), ["get_thread", "reply_to_thread"]);
});

test("mail that fails DMARC, is spam or quarantined never reaches the model", async () => {
  for (const message of [
    { ...MESSAGE, verdicts: { ...MESSAGE.verdicts, dmarc: "FAIL" } },
    { ...MESSAGE, verdicts: { ...MESSAGE.verdicts, spam: "FAIL" } },
    { ...MESSAGE, status: "quarantined" },
  ]) {
    const { client, calls } = mockSMTPfast({ message });
    let ran = false;
    const result = await handleEvent(event(), { client, runAgent: async () => ((ran = true), {}), log: quiet });
    assert.equal(result.status, "skipped");
    assert.equal(ran, false);
    assert.ok(!calls.some((c) => c.method === "POST"));
  }
  assert.equal(verdictProblem(MESSAGE), null);
});

test("other events and other inboxes are skipped", () => {
  assert.match(skipReason({ type: "email.received", data: {} }), /not an inbox.email.received/);
  assert.match(skipReason(event({ inbox_id: "in_other", email: { to: ["x@else.dev"] } }), { inbox: INBOX }), /not for the inbox/);
  assert.equal(skipReason(event(), { inbox: "support@yourdomain.com" }), null);
  assert.match(skipReason(event({ email: { direction: "outbound" } })), /not a received message/);
});

test("the webhook endpoint checks the signature and answers 202", async () => {
  const secret = "whsec_test";
  const handled = [];
  const server = createServer(webhookHandler({ secret, handle: async (e) => handled.push(e), onError: quiet }));
  await new Promise((resolve) => server.listen(0, resolve));
  const url = `http://127.0.0.1:${server.address().port}/webhook`;
  try {
    const body = JSON.stringify(event());
    const sign = (b) => createHmac("sha256", secret).update(b).digest("hex");
    const bad = await fetch(url, { method: "POST", body, headers: { "X-SMTPfast-Signature": sign("other") } });
    assert.equal(bad.status, 401);
    const good = await fetch(url, { method: "POST", body, headers: { "X-SMTPfast-Signature": sign(body) } });
    assert.equal(good.status, 202);
    const again = await fetch(url, { method: "POST", body, headers: { "X-SMTPfast-Signature": sign(body) } });
    assert.equal(again.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(handled.length, 1, "a retried delivery is not handled twice");
  } finally {
    server.close();
  }
});
