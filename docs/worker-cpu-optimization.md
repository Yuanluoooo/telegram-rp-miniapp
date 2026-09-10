# Workers Free: lower-cost chat streaming (2026-09-10)

Scope: reduce per-request CPU without upgrading the Worker or changing model
behavior. This complements [interruption recovery](stream-interruption-recovery.md);
it does not remove the platform CPU ceiling.

## Confirmed avoidable work

In installed `ai@6.0.67`, ordinary text output's `parsePartialOutput` returns the
entire accumulated answer. `createOutputTransformStream` serializes that prefix
again on every text delta, even for callers only consuming `fullStream`. Long
replies therefore incur growing prefix-processing costs. The same path adds
several TransformStreams, an unused tee branch, schema result allocations and
extra accumulated text copies. This is distinct from waiting for DeepSeek,
which does not itself consume Worker CPU.

`lib/model.ts` now uses native fetch and a small text-only SSE adapter in
`lib/deepseek-stream.ts`. Only each new provider event is parsed; the accumulated
answer is not repeatedly serialized. The SDK remains installed as an offline
test reference but is no longer imported by the production model path.

## Invariants

- `buildChatboxMessages`, the global prompt, cards, greetings, full history,
  stored reasoning replay, time reminders and role ordering are unchanged.
- Native requests match the installed provider's URL, POST method, explicit
  headers and raw JSON body, including `stream_options.include_usage` and empty
  v4 assistant `reasoning_content`. No generation controls were added: no
  temperature, thinking, reasoning effort, history truncation or token limit.
- Text reaches the client before upstream completion. Reasoning remains
  server-side and still updates liveness/status.
- Only stop/length plus nonempty text and clean EOF can succeed. DONE without
  a finish event, malformed events, transport errors and cancellation fail.
  As before, DONE is optional when a complete stop/length event precedes EOF.
- Preserve atomic save/refund guards, processing leases, cancellation recovery,
  authentication and the 4,000-credit welcome grant / 1,000-credit message cost.
- Tools and multimodal input are unsupported, as in the current application;
  unexpected tool deltas fail closed. Optional response metadata is validated
  with direct checks rather than per-event schema transforms.
- Mixed LF/CRLF/CR SSE delimiters, Unicode byte splits, comments, multiline data,
  usage-only tails and late network errors are tested. One intentional framing
  improvement: bare-CR-delimited complete events at EOF follow SSE semantics;
  the old eventsource parser could leave the final CR pending.

## Reproducible offline comparison

Run `node scripts/benchmark-model-stream.mjs`. This uses synthetic credentials,
neutral prompts and pre-encoded responses; fetch is mocked, so no external API
calls or real user data are used. Each case contains half reasoning and half
text deltas of eight characters. Both paths check identical complete text,
reasoning and callback counts. Two warmups precede five alternating batches of
five calls. Results include assertions and local JS/GC overhead, not network.

Recorded on Node 24.16.0 / Windows x64 (median CPU milliseconds per call):

| SSE events | Events per network chunk | SDK | Native | CPU ratio |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 1 | 53.0 | 3.2 | 16.6x |
| 1,000 | 8 | 28.2 | 3.2 | 8.8x |
| 5,000 | 1 | 203.2 | 15.6 | 13.0x |
| 5,000 | 8 | 340.6 | 15.6 | 21.8x |
| 10,000 | 1 | 912.4 | 68.8 | 13.3x |
| 10,000 | 8 | 725.0 | 28.0 | 25.9x |

Windows CPU measurements have coarse resolution; batching reduces but does not
eliminate noise. GC and memory pressure affect absolute results. These numbers
demonstrate lower processing cost, **not** guaranteed compliance with Workers
Free's CPU limit. Real requests additionally authenticate, load history, debit,
encode downstream SSE, renew leases and persist to D1. Very long replies or
histories can still exceed the free tier. Keep observing actual Worker CPU and
`exceededCpu` outcomes after deployment.

Built server JS totals changed from 1,578,814 to 1,253,494 bytes (about 20.6%
smaller, uncompressed; not the same measure as Wrangler upload/gzip size).

## Verification and follow-up

- All 95 tests passed with `CHATBOX_SOURCE_DIR` pointing at the existing pinned
  Chatbox checkout; TypeScript, targeted lint and the production build passed.
- Differential tests cover v4-pro, v4-flash and deepseek-chat; initial/legacy/
  persisted-card conversations; adjacent assistant reasoning; 120-turn history;
  time zones; configured endpoint slashes; Unicode and whitespace.
- Existing route tests still require first text before model completion and
  done only after successful persistence. Native partial failure also exercises
  the actual refund path, not just a mocked generator.
- No D1 migration, transcript rewrite, plan change or model API call is needed.
- A separate possible improvement is replacing POST's pre-charge full snapshot
  read with metadata only. This patch deliberately leaves those race-sensitive
  database paths unchanged; the post-charge full history read must be retained.

Cloudflare CPU semantics and limits:
https://developers.cloudflare.com/workers/platform/limits/#cpu-time
