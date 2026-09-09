// Opt-in: exactly three model calls, no production chat/credit writes. Prints
// request hashes and streaming metrics, never keys, prompts, reasoning or replies.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { streamText } from 'ai';
import { loadTs, root } from '../tests/load-ts.mjs';
if (!process.argv.includes('--live')) throw new Error('Explicit --live required: three billable model calls.');
const { converter, promptModule, messageModule, reminders, replayPolicy, DeepSeek, setProviderFetch } = await import('./compare-chatbox-v1231.mjs');
process.loadEnvFile(path.join(root, '.env.local'));
const config = { modelApiKey: process.env.MODEL_API_KEY, modelBaseUrl: process.env.MODEL_BASE_URL, modelName: process.env.MODEL_NAME };
if (!config.modelApiKey || new URL(config.modelBaseUrl).origin !== 'https://api.deepseek.com') throw new Error('Missing or out-of-scope provider configuration');
const { generateCharacterReply } = loadTs(path.join(root, 'lib/model.ts'), { '@/lib/database': { getRuntimeConfig: () => config } });
const { GLOBAL_SYSTEM_PROMPT } = loadTs(path.join(root, 'lib/system-prompt.ts'));
const { characterProfiles } = loadTs(path.join(root, 'lib/characters.ts'));
const character = characterProfiles.find(c => c.id === 'lin-lan');
const nativeFetch = globalThis.fetch;
let wire;
const fetcher = (url, init) => {
  assert.equal(new URL(url).origin, 'https://api.deepseek.com');
  wire = JSON.parse(init.body);
  return nativeFetch(url, init);
};
const sha = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const offset = 480;
const started = Math.floor(Date.now() / 1000);
const input = '这份周报第三页的数据和上个月对不上，你希望我先核对哪一项？';
const report = { scope: 'Real configured global prompt and card; neutral work question; no production database changes or quality scoring.', cases: [] };
async function appCall(name, history, opening) {
  let chunks = 0, firstTextMs;
  const begin = performance.now();
  const result = await generateCharacterReply(character, history, input, { isOpening: opening,
    utcOffsetMinutes: offset, signal: AbortSignal.timeout(180_000),
    onEvent: event => { if (event.type === 'delta') { chunks++; firstTextMs ??= Math.round(performance.now() - begin); } },
  });
  report.cases.push({ name, requestSha256: sha(wire), firstTextMs, totalMs: Math.round(performance.now()-begin),
    textChunks: chunks, textChars: result.content.length, reasoningChars: result.reasoning?.length ?? 0 });
  return result;
}
try {
  globalThis.fetch = fetcher;
  const opening = await appCall('app-opening', [], true);
  const history = [{ role: 'user', content: character.systemPrompt, kind: 'character_card', createdAt: started },
    { role: 'assistant', content: opening.content, reasoning: opening.reasoning, createdAt: Math.floor(Date.now()/1000) }];
  await appCall('app-followup', history, false);
  const appWire = wire;
  const raw = [{ id: 'system', role: 'system', contentParts: [{ type: 'text', text: GLOBAL_SYSTEM_PROMPT }] },
    ...history.map((m, i) => ({ id: `h-${i}`, role: m.role, timestamp: m.createdAt*1000,
      contentParts: [...(m.reasoning ? [{ type: 'reasoning', text: m.reasoning }] : []), { type: 'text', text: m.content }] })),
    { id: 'current', role: 'user', timestamp: Date.now(), contentParts: [{ type: 'text', text: input }] }];
  const runtime = promptModule.buildModelSystemPrompt(config.modelName, '', { conversationStartedAt: started*1000, conversationStartUtcOffsetMinutes: offset });
  const ordered = messageModule.sequenceMessages(reminders.insertTimeGapReminders(
    promptModule.injectModelSystemPrompt(config.modelName, raw, '', 'system', runtime), { anchorTimestamp: started*1000, now: Date.now() }));
  const messages = await converter.convertToModelMessages(ordered, () => { throw new Error('Unexpected attachment'); }, { modelSupportVision: false, ...replayPolicy });
  setProviderFetch(fetcher);
  const upstream = new DeepSeek({ apiKey: config.modelApiKey, model: { modelId: config.modelName } }, {});
  const begin = performance.now();
  const result = streamText({ model: upstream.getChatModel({}), messages, ...upstream.getCallSettings({}),
    maxRetries: 0, abortSignal: AbortSignal.timeout(180_000), onError: () => undefined });
  let chunks = 0, firstTextMs, textChars = 0, reasoningChars = 0;
  for await (const event of result.fullStream) {
    if (event.type === 'error') throw new Error('Provider failed; details suppressed');
    if (event.type === 'text-delta') { chunks++; textChars += event.text.length; firstTextMs ??= Math.round(performance.now()-begin); }
    if (event.type === 'reasoning-delta') reasoningChars += event.text.length;
  }
  report.cases.push({ name: 'tagged-chatbox-followup', requestSha256: sha(wire), firstTextMs,
    totalMs: Math.round(performance.now()-begin), textChunks: chunks, textChars, reasoningChars, finishReason: await result.finishReason });
  assert.deepEqual(wire, appWire, 'App and tagged Chatbox followup request body differ');
  report.identicalFollowupRequests = true;
  report.historicalReasoningChars = opening.reasoning?.length ?? 0;
  console.log(JSON.stringify(report, null, 2));
} catch {
  console.error(JSON.stringify({ failed: true, completedCalls: report.cases, error: 'Diagnostic failed; provider details suppressed to protect private data.' }));
  process.exitCode = 1;
} finally { globalThis.fetch = nativeFetch; }
