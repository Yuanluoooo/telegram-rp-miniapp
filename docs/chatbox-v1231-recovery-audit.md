# Chatbox v1.23.1 parity and pending recovery — 2026-09-09

User configuration: native DeepSeek API, deepseek-v4-flash, default thinking,
no temperature override, Memory explicitly off. Repository cloned into the
workspace; release v1.23.1 is d34159e964758f9d8f90b74250b0ff9a6895f775.

## Concrete differences addressed

- Chatbox saves reasoning deltas and replays them on all DeepSeek V4 assistant
  turns. The app previously discarded them, producing `reasoning_content: ""`
  despite identical visible transcripts. New records save/replay reasoning;
  the public history API does not expose it. No historical reasoning backfill.
- The upstream lockfile resolves ai 6.0.67, not the 6.0.11 declared lower bound.
  Installed app SDK aligned to 6.0.67; DeepSeek SDK remains 2.0.50.
- Client UTC offset now reaches both runtime metadata and gap reminders.
  No changes to the global prompt, role cards, message role, temperature or
  token limits. Memory instructions/tools remain absent as requested.

## Evidence and limits

`scripts/compare-chatbox-v1231.mjs` loads real release source for message
sequencing, injection, replay policy, converter and native provider. Controlled
full-body equality passes for saved reasoning, UTC and UTC+08:00, including a
one-hour gap. This is not a complete desktop UI, tool or compaction test.

Three authorized real API calls used the current global prompt and Lin Lan card
with a neutral work question, without writing user conversations/credits:

| Call | First visible text | Total | Text chunks |
| --- | ---: | ---: | ---: |
| App opening | 2128 ms | 3452 ms | 115 |
| App follow-up | 2473 ms | 4240 ms | 162 |
| Tagged Chatbox follow-up | 1587 ms | 3113 ms | 119 |

Both follow-ups used the exact same generated opening and saved reasoning.
Their complete HTTP request SHA-256 matched:
`83a6a30fdd52474364014c4ec132c9faf6a8740eadb032143557e8a6c5d33cc6`.
Both completed normally. Replies still differed in length under stochastic
generation; these measurements are not evidence of equal subjective quality.
Reasoning replay cannot explain an initial opening with no assistant history.
Older sessions missing reasoning need a new conversation for a clean comparison.
Desktop retry host, snapshot timing/timezone travel, context compaction, agent
and tools remain outside this bounded comparison. No claim of whole-app parity.

## Pending recovery

Live D1 inspection found one charged processing request with no heartbeat for
over seven minutes and no refund. No transcript content was inspected. The
previous recovery route repeatedly initialized the account and loaded full
history; header/body reads and provider/refund lifetimes were unbounded.

Added lightweight authenticated per-character status polling, targeted stale
refunds, 20-second refresh timeout, 30-second header timeout, 60-second client
stream idle timeout, 90-second provider idle timeout (reasoning counts as activity),
20-minute total request deadline and 10-second refund confirmation timeout.
Recovery rechecks heartbeat in the atomic refund transaction; a 22-minute hard
database lease also prevents indefinitely renewed abandoned work. Refund notices
require a matching ledger entry, not merely disappearance of pending state.
Failed refreshes continue recovery without automatically resending a message.

Tests cover lost connections, hung provider/body/refund, preserved reasoning,
refund-versus-success races, ownership, reset revisions and no duplicate debit.
Existing Cloudflare Free CPU-limit kills are not removed by these changes.
