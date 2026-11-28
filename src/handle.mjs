// What to do with one inbox.email.received event. The checks here are plain
// code: an email cannot talk its way past them.

/** Why this event gets no draft, or null when the agent should answer it. */
export function skipReason(event, { inboxId }) {
  if (!inboxId) throw new Error("skipReason needs the configured inbox id");
  if (event?.type !== "inbox.email.received") return `not an inbox.email.received event (${event?.type})`;
  const d = event.data ?? {};
  if (!d.inbox_id || !d.thread_id || !d.email_id) return "the event has no inbox, thread or email id";
  // Exact id match only: addresses and display names in the event are the sender's to shape.
  if (d.inbox_id !== inboxId) return `not for the inbox ${inboxId}`;
  if (d.email?.direction && d.email.direction !== "inbound") return "not a received message";
  return null;
}

/**
 * Fails closed: a message reaches the model only when its DMARC, spam and
 * virus verdicts are all PASS. A missing or unknown verdict is a skip.
 * `acceptDmarc` can add values such as GRAY (the sender's domain has no
 * DMARC policy), at your own risk.
 */
export function verdictProblem(message, { acceptDmarc = ["PASS"] } = {}) {
  if (message?.status === "quarantined") return "quarantined by the virus scan";
  const v = message?.verdicts;
  if (!v || typeof v !== "object") return "no verdicts on the message";
  const value = (key) => (typeof v[key] === "string" ? v[key].toUpperCase() : null);
  const dmarc = value("dmarc");
  const accepted = acceptDmarc.map((a) => String(a).toUpperCase());
  if (!dmarc || !accepted.includes(dmarc)) return `DMARC is ${dmarc ?? "missing"}, not ${accepted.join(" or ")}`;
  if (value("spam") !== "PASS") return `spam verdict is ${value("spam") ?? "missing"}, not PASS`;
  if (value("virus") !== "PASS") return `virus verdict is ${value("virus") ?? "missing"}, not PASS`;
  return null;
}

/**
 * Handle one event: check it, read the message's verdicts, let the agent
 * write a reply draft, and print where a person reviews it. `inboxId` is the
 * configured inbox; the event's own inbox id is only compared with it.
 */
export async function handleEvent(event, { client, runAgent, inboxId, acceptDmarc, log = console.log }) {
  const skip = skipReason(event, { inboxId });
  if (skip) {
    log(`skipped: ${skip}`);
    return { status: "skipped", reason: skip };
  }
  const { thread_id, email_id } = event.data;
  const message = await client.inboxes.threads.emails.get(inboxId, thread_id, email_id);
  const problem = verdictProblem(message, { acceptDmarc });
  if (problem) {
    log(`skipped ${email_id}: ${problem}`);
    return { status: "skipped", reason: problem };
  }
  const result = await runAgent({ client, inboxId, threadId: thread_id, emailId: email_id });
  if (!result.draft) {
    log(`no draft for ${email_id}: ${result.error ?? "the agent did not write one"}`);
    return { status: "no_draft", error: result.error, summary: result.summary };
  }
  log(`draft ${result.draft.draft_id} (revision ${result.draft.revision}) written for thread ${thread_id}`);
  log(`review and send it: ${result.draft.review_url} -> inbox ${inboxId} -> Drafts`);
  return { status: "drafted", draft: result.draft, summary: result.summary };
}

/** Parse SMTPFAST_ACCEPT_DMARC ("PASS,GRAY") into a list; PASS only by default. */
export function acceptDmarcFrom(value) {
  const list = String(value ?? "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  return list.length > 0 ? list : ["PASS"];
}
