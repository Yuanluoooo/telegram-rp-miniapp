// SPDX-License-Identifier: GPL-3.0-only
// Adapted from chatboxai/chatbox at e97c1dbd4ad02d6e017b6ac4176e103f3175cb64.
// See README.md and LICENSE in this directory for provenance and adaptations.

import type { Message } from './types';
const cloneDeep = structuredClone;

export function getMessageText(message: Message, includeImagePlaceHolder = true, includeReasoning = false): string {
  if (message.contentParts && message.contentParts.length > 0) {
    return message.contentParts
      .map((c) => {
        if (c.type === 'reasoning') {
          return includeReasoning ? c.text : null
        }
        if (c.type === 'text') {
          return c.text
        }
        if (c.type === 'image') {
          return includeImagePlaceHolder ? '[image]' : null
        }
        return ''
      })
      .filter((c) => c !== null)
      .join('\n')
  }
  return ''
}

export function cloneMessage(message: Message): Message {
  return cloneDeep(message)
}

export function isEmptyMessage(message: Message): boolean {
  return getMessageText(message, true, true).length === 0 && !message.files?.length && !message.links?.length
}

export function mergeMessages(a: Message, b: Message): Message {
  const ret = cloneMessage(a)
  // Merge contentParts
  ret.contentParts = [...(ret.contentParts || []), ...(b.contentParts || [])]

  return ret
}

function hasCompletedToolCalls(message: Message): boolean {
  return Boolean(
    message.contentParts?.some(
      (part) => part.type === 'tool-call' && (part.state === 'result' || part.state === 'error')
    )
  )
}

/**
 * Completed tool calls carry no text but are real model content: a resumed
 * tool-call-only assistant message must stay in the request, otherwise the
 * model loses the tool history it is supposed to continue from.
 */
function isEmptyForModelRequest(message: Message): boolean {
  return !hasCompletedToolCalls(message) && isEmptyMessage(message)
}

/**
 * SequenceMessages organizes and orders messages to follow the sequence: system -> user -> assistant -> user -> etc.
 * 这个方法只能用于 llm 接口请求前的参数构造，因为会过滤掉消息中的无关字段，所以不适用于其他消息存储的场景
 * 这个方法本质上是 golang API 服务中方法的 TypeScript 实现
 * @param msgs
 * @returns
 */
export function sequenceMessages(msgs: Message[]): Message[] {
  const orderedMessages = orderSteeredMessagesForModel(msgs)
  // Merge all system messages first
  let system: Message = {
    id: '',
    role: 'system',
    contentParts: [],
  }
  for (const msg of orderedMessages) {
    if (msg.role === 'system') {
      system = mergeMessages(system, msg)
    }
  }
  // Initialize the result array with the non-empty system message, if present
  const ret: Message[] = !isEmptyMessage(system) ? [system] : []
  let next: Message = {
    id: '',
    role: 'user',
    contentParts: [],
  }
  let isFirstUserMsg = true // Special handling for the first user message
  for (const msg of orderedMessages) {
    // Skip the already processed system messages or empty messages
    if (msg.role === 'system' || isEmptyForModelRequest(msg)) {
      continue
    }
    // Merge consecutive messages from the same role
    if (msg.role === next.role) {
      next = mergeMessages(next, msg)
      continue
    }
    // Merge all assistant messages as a quote block if constructing the first user message
    if (isEmptyMessage(next) && isFirstUserMsg && msg.role === 'assistant') {
      // Quoting flattens the message to text and would erase completed tool calls
      // (the resumed history a continuation depends on, e.g. with a message limit
      // of 0). Keep the message whole behind a placeholder user turn instead.
      if (hasCompletedToolCalls(msg)) {
        ret.push({ id: 'user_before_assistant_id', role: 'user', contentParts: [{ type: 'text', text: 'OK.' }] })
        isFirstUserMsg = false
        next = msg
        continue
      }
      const text = getMessageText(msg)
      // Split and quote each line, preserving empty lines
      const lines = text.split('\n')
      // Remove the last empty element only if text ends with newline
      const linesToQuote = text.endsWith('\n') ? lines.slice(0, -1) : lines
      const quotedText = linesToQuote.map((line) => `> ${line}`).join('\n')
      // Add back the ending newline(s) to match original structure
      const quote = text.endsWith('\n\n') ? `${quotedText}\n\n` : `${quotedText}\n`
      // Clone the message to avoid mutating the original, which could cause
      // duplicate ">" prefixes if sequenceMessages is called multiple times
      const quotedMsg = cloneMessage(msg)
      quotedMsg.contentParts = [{ type: 'text', text: quote }]
      next = mergeMessages(next, quotedMsg)
      continue
    }
    // If not the first user message, add the current message to the result and start a new one
    if (!isEmptyForModelRequest(next)) {
      ret.push(next)
      isFirstUserMsg = false
    }
    next = msg
  }
  // Add the last message if it's not empty
  if (!isEmptyForModelRequest(next)) {
    ret.push(next)
  }
  // If there's only one system message, convert it to a user message
  if (ret.length === 1 && ret[0].role === 'system') {
    ret[0].role = 'user'
  }
  return ret
}

/**
 * Legacy steering records (alpha builds before true-order persistence) stored
 * the steered user AFTER the assistant reply it interrupted, so old transcripts
 * need their causal order restored before model calls: the model saw those user
 * messages before completing that assistant reply, and they must not remain as
 * unanswered trailing turns.
 *
 * Current builds persist steering in true causal order instead — the
 * interrupted assistant segment is finalized with finishReason 'steered' before
 * the steered user is inserted — so their records are skipped here and need no
 * reordering. (This also covers the degraded failure shape where a
 * continuation could not be created: the owning assistant then keeps a normal
 * finishReason and its trailing steered user is reordered like a legacy
 * record.)
 *
 * Multiple consecutive steered messages keep their original order. The
 * transform is idempotent, which lets both context construction (before message
 * limits/compaction) and final request sequencing apply it safely.
 */
export function orderSteeredMessagesForModel(messages: Message[]): Message[] {
  const ordered = [...messages]
  for (let index = 1; index < ordered.length; index += 1) {
    const message = ordered[index]
    if (message.role !== 'user' || !message.steered) continue

    // A compaction summary may have been inserted between a legacy steered
    // user and the assistant it interrupted (the summary is persisted right
    // after its boundary message). Look through summaries so the causal
    // restore still reaches the interrupted assistant; otherwise the steered
    // user stays after the boundary and shows up in both the summary and the
    // post-boundary context.
    let targetIndex = index
    while (targetIndex > 0 && ordered[targetIndex - 1].isSummary) {
      targetIndex -= 1
    }
    if (targetIndex === 0) continue

    const previous = ordered[targetIndex - 1]
    if (previous.role !== 'assistant' || previous.finishReason === 'steered') continue

    ordered.splice(index, 1)
    ordered.splice(targetIndex - 1, 0, message)
  }
  return ordered
}
