// A webhook endpoint for inbox.email.received: node src/server.mjs
import { createServer } from "node:http";
import { SMTPfast } from "@smtpfast/sdk";
import { acceptDmarcFrom, handleEvent } from "./handle.mjs";
import { webhookHandler } from "./webhook.mjs";

const secret = process.env.SMTPFAST_WEBHOOK_SECRET;
if (!secret) throw new Error("Set SMTPFAST_WEBHOOK_SECRET to the webhook's signing secret.");
if (!process.env.SMTPFAST_INBOX) throw new Error("Set SMTPFAST_INBOX to the inbox id or address the agent answers.");
const framework = process.env.AGENT_FRAMEWORK || "ai-sdk";
const { runAgent } = await import(framework === "openai-agents" ? "./agents/openai-agents.mjs" : "./agents/ai-sdk.mjs");
const client = new SMTPfast(); // SMTPFAST_API_KEY: inbound:read only, so it cannot send
const port = Number(process.env.PORT || 3000);

// The API takes an id or an address; events carry the id, compared exactly.
const inbox = await client.inboxes.get(process.env.SMTPFAST_INBOX);
const acceptDmarc = acceptDmarcFrom(process.env.SMTPFAST_ACCEPT_DMARC);

const handle = (event) => handleEvent(event, { client, runAgent, inboxId: inbox.id, acceptDmarc });
createServer(webhookHandler({ secret, handle })).listen(port, () =>
  console.log(`listening on http://localhost:${port}/webhook for ${inbox.email_address} (${framework})`),
);
