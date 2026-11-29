# Support agent demo

A support email agent with a person in the loop. When an email arrives in an SMTPfast inbox, a webhook starts the agent. The agent reads the thread and writes a reply draft. It cannot send: a person opens the dashboard, reads the draft and sends it.

```text
customer -> support@yourdomain.com -> inbox.email.received webhook -> src/server.mjs
                                                                        |
                         checks in code: signature, inbox, DMARC, spam,  |
                         quarantine                                      v
person reviews and sends <- reply draft in the thread <- agent: get_thread, reply_to_thread
```

It uses the email tools in `@smtpfast/sdk` (`@smtpfast/sdk/ai` for the Vercel AI SDK, `@smtpfast/sdk/openai-agents` for the OpenAI Agents SDK). It is plain Node.js, with no web framework.

## What keeps it safe

- **The key cannot send.** The agent's API key has only `inbound:read`. That is enough to read mail and write drafts. Sending a draft needs `email:send`, so the server refuses any send, whatever an email says.
- **Two tools only.** The model gets `get_thread` and `reply_to_thread`. A reply draft goes to the person who wrote the message (its Reply-To or From); the model cannot choose other recipients.
- **Checks in code, before the model.** A bad webhook signature gets a 401. Only events for the configured inbox count, matched by its exact id. A message reaches the model only when its DMARC, spam and virus verdicts are all `PASS`; anything else, including a missing verdict or a quarantined message, is skipped and logged.
- **Email is data.** The tools put subjects, names and bodies inside `<untrusted_email_content>` blocks, and the instructions tell the model not to follow text in them. This lowers the risk of prompt injection; the key is the real limit.

## Set up

You need an SMTPfast plan with inboxes, a domain with receiving turned on, Node.js 22 or later, and an OpenAI API key.

1. In the dashboard, create an inbox for your support address.
2. Create an API key with only `inbound:read`. This is `SMTPFAST_API_KEY`.
3. Add a webhook for the `inbox.email.received` event, pointing at `https://<your host>/webhook`. Copy its signing secret into `SMTPFAST_WEBHOOK_SECRET`. For a local run, expose port 3000 with a tunnel.
4. Install and start:

```bash
npm install
export SMTPFAST_API_KEY=...           # inbound:read only
export SMTPFAST_WEBHOOK_SECRET=...
export OPENAI_API_KEY=...
export SMTPFAST_INBOX=support@yourdomain.com   # the inbox to answer, by id or address
export AGENT_FRAMEWORK=ai-sdk                  # or openai-agents
npm start
```

When an email arrives, the server prints something like:

```text
draft cmh2dr4ft (revision 1) written for thread cmh2thr3d
review and send it: https://smtpfa.st/inbound -> inbox cmh2inb0x -> Drafts
```

At start the server looks up `SMTPFAST_INBOX` and from then on answers only events whose `inbox_id` is that inbox's id.

DMARC is `GRAY` when the sender's domain has no DMARC policy, which is common for small senders. Such mail is skipped by default. To answer it too, set `SMTPFAST_ACCEPT_DMARC=PASS,GRAY`; the sender address of that mail is not proven.

`OPENAI_MODEL` changes the model (default `gpt-5-mini`). Each email costs one short model run on your OpenAI account.

Both agents use the OpenAI Responses API. For another OpenAI-compatible host, set `OPENAI_BASE_URL` and use that host's key and model name, for example `OPENAI_BASE_URL=https://inference.do-ai.run/v1` and `OPENAI_MODEL=openai-gpt-5-mini` for DigitalOcean serverless inference. The AI SDK agent sends `store: false`, so the provider keeps no copy of the responses and each step is sent in full. Hosts with zero data retention, such as DigitalOcean, need this.

## Files

| File | What it does |
| --- | --- |
| `src/server.mjs` | The HTTP server on `PORT` (3000). |
| `src/webhook.mjs` | Checks the signature, answers 202 at once, drops repeated deliveries. |
| `src/handle.mjs` | The checks in code, then the agent, then the dashboard link. |
| `src/agents/ai-sdk.mjs` | The agent on the Vercel AI SDK (`generateText`). |
| `src/agents/openai-agents.mjs` | The same agent on the OpenAI Agents SDK (`Agent`, `run`). |
| `src/agents/prompt.mjs` | The instructions both agents share. |

## Tests

```bash
npm test
```

The tests run the whole flow for both frameworks with a mocked SMTPfast API and scripted models, so they need no keys and call no model. They check that a received email becomes a reply draft to the sender and that nothing is sent, that only mail with all verdicts `PASS` reaches the model, that only the configured inbox's events count, and that the webhook rejects a bad signature.

`scripts/live-check.mjs` runs the same flow against the real API with the scripted models: it creates a temporary inbox, sends it one email, runs both agents and deletes the drafts and the inbox. It needs a maintainer key with `domain:write`, `email:send` and `inbound:read` (see the comment at the top of the file).

## Note

Until the agent tools are released on npm, `@smtpfast/sdk` is installed from `vendor/smtpfast-sdk-0.2.0.tgz`, a build of the SDK's agent tools branch.
