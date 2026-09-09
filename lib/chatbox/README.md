# Chatbox chat-mode compatibility

Source: https://github.com/chatboxai/chatbox
Pinned release: v1.23.1 (d34159e964758f9d8f90b74250b0ff9a6895f775)
Initially vendored at e97c1dbd4ad02d6e017b6ac4176e103f3175cb64; the relevant
chat source is identical in that commit and the release tag.
License: GPL-3.0-only; full upstream license included as LICENSE.
Copyright: Chatbox contributors (upstream source).

Vendored code:
- message.ts: getMessageText, cloneMessage, isEmptyMessage, mergeMessages,
  hasCompletedToolCalls, isEmptyForModelRequest, sequenceMessages and
  orderSteeredMessagesForModel from src/shared/utils/message.ts.
- system-reminder.ts: src/shared/utils/system-reminder.ts.
- prompt.ts: ModelSystemPromptMetadataOptions, buildModelSystemPrompt and
  injectModelSystemPrompt from src/renderer/packages/model-calls/message-utils.ts.

Adaptations: imports point to local structural types; structuredClone replaces
lodash cloneDeep for our plain data objects; Date.now replaces dayjs().valueOf()
for a synthetic message ID. Device UTC offset is sent by the client; the
server reminder helper accepts it explicitly because Workers run in UTC.

The adapter in ../chatbox-request.ts supports text and historical reasoning with no tools,
attachments, agent persona, memories or compaction. Completed history is selected
by the existing D1 query. It is deliberately not a copy of the entire Chatbox
desktop application. Native DeepSeek requests use the release lockfile's ai 6.0.67 and
@ai-sdk/deepseek 2.0.50 transport already used upstream, with default thinking
and no temperature or output limit.

New sessions submit the unmodified character card as their first user turn.
The opening is generated and stored as an assistant turn; follow-up requests
replay both. No application-written hierarchy wrapper is inserted. The only
added runtime instructions come from the vendored Chatbox prompt functions.
Legacy sessions without a stored card prepend the card and their configured
opening for compatibility. They cannot retroactively obtain a generated opening.
Historical reasoning missing from old records cannot be reconstructed either.
New assistant turns persist reasoning server-side and replay it on DeepSeek V4
as Chatbox does; public transcript APIs intentionally expose visible text only.

Run node --test tests/chatbox-request.test.mjs. To compare the vendored helpers
against an upstream checkout, set CHATBOX_SOURCE_DIR to the pinned checkout.
These tests mock the provider, use neutral fixtures, and make no paid model calls.

`node scripts/compare-chatbox-v1231.mjs` additionally loads the real tagged
reasoning replay policy, message converter and native provider (rather than
using local copies as a reference). It compares the full SDK HTTP body with
synthetic reasoning, Memory off, default thinking and no sampling override,
including UTC+08:00 and a one-hour gap. It does not execute the UI harness,
memory/tools, compaction or the desktop retry host. Timezone travel and the
desktop snapshot capture instant are not reproduced by a frozen test fixture.
