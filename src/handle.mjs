// What to do with one inbox.email.received event. The checks here are plain
// code: an email cannot talk its way past them.

/** Why this message gets no draft, or null when the agent should answer it. */
export function skipReason(event, { inbox } = {}) {
  if (event?.type !== "inbox.email.received") return `not an inbox.email.received event (${event?.type})`;
  const d = event.data ?? {};
  if (!d.inbox_id || !d.thread_id || !d.email_id) return "the event has no inbox, thread or email id";
  if (inbox && d.inbox_id !== inbox && !(d.email?.to ?? []).some((to) => String(to).toLowerCase().includes(inbox.toLowerCase()))) {
    return `not for the inbox ${inbox}`;
  }
  if (d.email?.direction && d.email.direction !== "inbound") return "not a received message";
  return null;
}

/** Verdicts that rule a message out before any model sees it. */
export function verdictProblem(message) {
  const v = message?.verdicts ?? {};
  if (message?.status === "quarantined") return "quarantined by the virus scan";
  if (String(v.dmarc ?? "").toUpperCase() === "FAIL") return "DMARC failed, so the sender may be forged";
  if (String(v.spam ?? "").toUpperCase() === "FAIL") return "marked as spam";
  return null;
}

/**
 * Handle one event: check it, read the message's verdicts, let the agent
 * write a reply draft, and print where a person reviews it.
 */
export async function handleEvent(event, { client, runAgent, inbox, log = console.log }) {
  const skip = skipReason(event, { inbox });
  if (skip) {
    log(`skipped: ${skip}`);
    return { status: "skipped", reason: skip };
  }
  const { inbox_id, thread_id, email_id } = event.data;
  const message = await client.inboxes.threads.emails.get(inbox_id, thread_id, email_id);
  const problem = verdictProblem(message);
  if (problem) {
    log(`skipped ${email_id}: ${problem}`);
    return { status: "skipped", reason: problem };
  }
  const result = await runAgent({ client, inboxId: inbox_id, threadId: thread_id, emailId: email_id });
  if (!result.draft) {
    log(`no draft for ${email_id}: ${result.error ?? "the agent did not write one"}`);
    return { status: "no_draft", error: result.error, summary: result.summary };
  }
  log(`draft ${result.draft.draft_id} (revision ${result.draft.revision}) written for thread ${thread_id}`);
  log(`review and send it: ${result.draft.review_url} -> inbox ${inbox_id} -> Drafts`);
  return { status: "drafted", draft: result.draft, summary: result.summary };
}
