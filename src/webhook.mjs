import { parseWebhook } from "@smtpfast/sdk";

/**
 * A node:http request handler for POST /webhook. It checks the signature,
 * answers 202 at once (a model call can outlast the delivery timeout) and
 * then hands the event to `handle`. A retried delivery of a message already
 * in progress is dropped; a reply draft for the same message is updated, not
 * duplicated, by the API anyway.
 */
export function webhookHandler({ secret, handle, onError = (id, err) => console.error(`failed on ${id}:`, err.message) }) {
  const seen = new Set();
  return async (req, res) => {
    if (req.method !== "POST" || req.url !== "/webhook") return void res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let event;
    try {
      event = await parseWebhook({ payload: Buffer.concat(chunks).toString("utf8"), headers: req.headers, secret });
    } catch {
      return void res.writeHead(401).end("bad signature");
    }
    res.writeHead(202).end("accepted");
    const id = event.data?.email_id;
    if (id && seen.has(id)) return;
    if (id) seen.add(id);
    try {
      await handle(event);
    } catch (err) {
      if (id) seen.delete(id);
      onError(id, err);
    }
  };
}
