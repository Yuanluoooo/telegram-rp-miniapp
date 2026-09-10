# Streaming interruption recovery (2026-09-10)

The owner's Cloudflare screenshot shows `Worker exceeded CPU time limit` for
`POST https://muyu.bar/api/chat` around 03:13–06:31 GMT+8. This is platform
termination, not evidence that the model forgot its prompt. A killed invocation
cannot be relied on to execute `catch`, refund, or renew its processing lease.

This patch fixes recovery, **not the Workers Free CPU ceiling**. No model,
prompt, request parameters, token limits, subscription, or resource plan changes.

- An accepted stream that ends without a confirmed terminal event triggers a
  separate authenticated `/api/chat/cancel` request for that exact user message.
- The server checks ownership and character, then uses the existing atomic
  refund/save guards. Save wins: keep the reply/charge. Refund wins: mark failed,
  release the processing lock, and prevent late save. Repeated recovery cannot
  refund twice or cancel a newer request.
- The client reads a fresh, versioned transcript before enabling send. Pending
  recovery retains the partial bubble and notice. Failed normal messages return
  to the draft; the client never automatically repeats the model request.
- Recovery retries through the existing polling loop if an individual request
  fails. Before receiving stream metadata, or after a page reload discards local
  recovery state, the existing 120-second stale lease recovery is still the
  fallback. It runs on status/snapshot requests, not only on a new chat message.
- Heartbeat failures now have bounded retry tolerance instead of aborting on a
  single transient error. Lost leases abort; ordinary stream failure closes the
  upstream before settlement. Saves and refund confirmation are bounded.
- Diagnostics include only allowlisted failure codes and opaque request IDs;
  no chat text, prompts, reasoning, credentials, or raw provider errors.

Synthetic tests cover killed streams, lost completion events, recovery retries,
commit/refund races, request ownership, late old-message retries, stalled error
bodies, transient/hung heartbeats, and disconnect during save. They do not prove
that a long model response can fit inside the production free-tier CPU budget.

Cloudflare limits: https://developers.cloudflare.com/workers/platform/limits/
