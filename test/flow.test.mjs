import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { setTracingDisabled } from "@openai/agents";
import { acceptDmarcFrom, handleEvent, skipReason, verdictProblem } from "../src/handle.mjs";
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
      inboxId: INBOX,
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

test("the AI SDK agent asks the provider not to store responses", async () => {
  const { client } = mockSMTPfast();
  const model = scriptedAiModel();
  await runAiSdk({ client, inboxId: INBOX, threadId: "th_1", emailId: "em_1", model });
  assert.ok(model.doGenerateCalls.length > 1);
  for (const call of model.doGenerateCalls) assert.equal(call.providerOptions?.openai?.store, false);
});

test("only mail with DMARC, spam and virus all PASS reaches the model", async () => {
  const v = MESSAGE.verdicts;
  for (const message of [
    { ...MESSAGE, verdicts: { ...v, dmarc: "FAIL" } },
    { ...MESSAGE, verdicts: { ...v, dmarc: "GRAY" } },
    { ...MESSAGE, verdicts: { ...v, dmarc: "PROCESSING_FAILED" } },
    { ...MESSAGE, verdicts: { ...v, dmarc: null } },
    { ...MESSAGE, verdicts: { spf: "PASS", dkim: "PASS" } },
    { ...MESSAGE, verdicts: null },
    { ...MESSAGE, verdicts: undefined },
    { ...MESSAGE, verdicts: { ...v, spam: "FAIL" } },
    { ...MESSAGE, verdicts: { ...v, spam: "GRAY" } },
    { ...MESSAGE, verdicts: { ...v, virus: "PROCESSING_FAILED" } },
    { ...MESSAGE, verdicts: { ...v, virus: 1 } },
    { ...MESSAGE, status: "quarantined" },
  ]) {
    const { client, calls } = mockSMTPfast({ message });
    let ran = false;
    const lines = [];
    const result = await handleEvent(event(), { client, inboxId: INBOX, runAgent: async () => ((ran = true), {}), log: (l) => lines.push(l) });
    assert.equal(result.status, "skipped", JSON.stringify(message.verdicts));
    assert.equal(ran, false);
    assert.ok(!calls.some((c) => c.method === "POST"));
    assert.match(lines[0], /^skipped em_1: /);
  }
  assert.equal(verdictProblem(MESSAGE), null);
  assert.equal(verdictProblem({ ...MESSAGE, verdicts: { ...v, dmarc: "pass", spam: "pass", virus: "pass" } }), null);
});

test("GRAY DMARC passes only when you opt in", () => {
  const gray = { ...MESSAGE, verdicts: { ...MESSAGE.verdicts, dmarc: "GRAY" } };
  assert.match(verdictProblem(gray), /DMARC is GRAY, not PASS/);
  assert.equal(verdictProblem(gray, { acceptDmarc: acceptDmarcFrom("PASS, gray") }), null);
  assert.deepEqual(acceptDmarcFrom(undefined), ["PASS"]);
  assert.deepEqual(acceptDmarcFrom(" , "), ["PASS"]);
});

test("other events and other inboxes are skipped", () => {
  assert.match(skipReason({ type: "email.received", data: {} }, { inboxId: INBOX }), /not an inbox.email.received/);
  assert.match(skipReason(event({ email: { direction: "outbound" } }), { inboxId: INBOX }), /not a received message/);
  assert.equal(skipReason(event(), { inboxId: INBOX }), null);
  // Only the exact inbox id counts, not addresses or names the sender controls.
  for (const data of [
    { inbox_id: "in_other", email: { to: ["support@yourdomain.com"] } },
    { inbox_id: "in_other", email: { to: ["support@yourdomain.com.evil.dev"] } },
    { inbox_id: "in_other", email: { to: [`"${INBOX}" <x@evil.dev>`] } },
    { inbox_id: `${INBOX}x` },
    { inbox_id: INBOX.toUpperCase() },
  ]) {
    assert.match(skipReason(event(data), { inboxId: INBOX }), /not for the inbox/, JSON.stringify(data));
  }
  assert.throws(() => skipReason(event(), {}), /configured inbox id/);
});

test("the configured inbox is used for every call, not the event's", async () => {
  const { client, calls } = mockSMTPfast();
  let seen;
  await handleEvent(event(), {
    client,
    inboxId: INBOX,
    runAgent: async (args) => ((seen = args.inboxId), { draft: { draft_id: "dr_1", revision: 1, review_url: "https://smtpfa.st/inbound" } }),
    log: quiet,
  });
  assert.equal(seen, INBOX);
  assert.ok(calls.every((c) => c.path.startsWith(`/v1/inboxes/${INBOX}/`)));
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
