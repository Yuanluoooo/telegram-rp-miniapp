# Chatbox chat-mode compatibility

Source: https://github.com/chatboxai/chatbox
Pinned revision: e97c1dbd4ad02d6e017b6ac4176e103f3175cb64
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
for a synthetic message ID. The application supplies a stable UTC conversation
anchor because Workers have no Chatbox device timezone.

The adapter in ../chatbox-request.ts supports plain text chat with no tools,
attachments, agent persona, memories or compaction. Completed history is selected
by the existing D1 query. It is deliberately not a copy of the entire Chatbox
desktop application. Native DeepSeek requests use the same ai 6.0.11 and
@ai-sdk/deepseek 2.0.50 transport already used upstream, with default thinking
and no temperature or output limit.

New sessions submit the unmodified character card as their first user turn.
The opening is generated and stored as an assistant turn; follow-up requests
replay both. No application-written hierarchy wrapper is inserted. The only
added runtime instructions come from the vendored Chatbox prompt functions.
Legacy sessions without a stored card prepend the card and their configured
opening for compatibility. They cannot retroactively obtain a generated opening.

Run node --test tests/chatbox-request.test.mjs. To compare the vendored helpers
against an upstream checkout, set CHATBOX_SOURCE_DIR to the pinned checkout.
These tests mock the provider, use neutral fixtures, and make no paid model calls.
