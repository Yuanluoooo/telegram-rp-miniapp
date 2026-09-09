// Opt-in diagnostic: two paid requests, a neutral office scene, no database writes.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { streamText } from 'ai';
import { loadTs, root } from '../tests/load-ts.mjs';

if (!process.argv.includes('--live')) throw new Error('Use --live only with authorization to spend API tokens.');
process.loadEnvFile(path.join(root, '.env.local'));
const { MODEL_API_KEY: apiKey, MODEL_BASE_URL: baseURL, MODEL_NAME: model } = process.env;
if (!apiKey || !baseURL || !model) throw new Error('Missing model configuration');
const endpoint = new URL(baseURL);
if (endpoint.origin !== 'https://api.deepseek.com') throw new Error('This diagnostic is scoped to the configured DeepSeek endpoint.');
const { GLOBAL_SYSTEM_PROMPT: globalPrompt } = loadTs(path.join(root, 'lib/system-prompt.ts'));
const { characterProfiles } = loadTs(path.join(root, 'lib/characters.ts'));
const character = characterProfiles.find((entry) => entry.id === 'lin-lan');
const { buildChatboxMessages } = loadTs(path.join(root, 'lib/chatbox-request.ts'));
const { sequenceMessages } = loadTs(path.join(root, 'lib/chatbox/message.ts'));
const { injectModelSystemPrompt, buildModelSystemPrompt } = loadTs(path.join(root, 'lib/chatbox/prompt.ts'));
const now = Math.floor(Date.now() / 1000) * 1000;
const userMessage = '这份周报第三页的数据和上个月对不上，你希望我先核对哪一项？';
const runtime = buildModelSystemPrompt(model, '', { conversationStartedAt: now, conversationStartUtcOffsetMinutes: 0 });
const raw = (role, text, index) => ({ id: String(index), role, timestamp: now, contentParts: [{ type: 'text', text }] });
const convert = (message) => ({ role: message.role, content: message.role === 'system'
  ? message.contentParts.map((part) => part.text).join('\n') : message.contentParts });
const normalize = (messages) => sequenceMessages(injectModelSystemPrompt(model, messages, '', 'system', runtime)).map(convert);
const reference = normalize([raw('system', globalPrompt, 0), raw('user', character.systemPrompt, 1), raw('assistant', character.greeting, 2), raw('user', userMessage, 3)]);
const variants = [
  ['fixed-app', buildChatboxMessages({ systemPrompt: globalPrompt, characterCard: character.systemPrompt,
    greeting: character.greeting, history: [], userMessage, model, now })], ['chatbox-reference', reference],
];
const sha = (value) => createHash('sha256').update(value).digest('hex');
const report = { model, endpoint: endpoint.origin + endpoint.pathname, input: userMessage,
  note: 'Same global prompt, card, opening and user text. Two stochastic calls do not establish a quality ranking.', cases: [] };
for (const [name, messages] of variants) {
  const started = performance.now();
  let firstTextMs;
  let textChunks = 0;
  let wire;
  const provider = createDeepSeek({ apiKey, baseURL: baseURL.replace(/\/$/, ''), fetch: async (url, init) => {
    wire = JSON.parse(init.body);
    return fetch(url, init);
  } });
  const result = streamText({ model: provider.chat(model), messages, maxRetries: 0,
    abortSignal: AbortSignal.timeout(180_000), onError: () => undefined });
  let answer = '';
  for await (const part of result.fullStream) {
    if (part.type === 'error') throw new Error(`Provider failed during ${name}; details suppressed to protect credentials.`);
    if (part.type === 'text-delta' && part.text) {
      firstTextMs ??= Math.round(performance.now() - started);
      textChunks++;
      answer += part.text;
    }
  }
  const usage = await result.usage;
  report.cases.push({ name, wireSha256: sha(JSON.stringify(wire)),
    wireKeys: Object.keys(wire), messages: wire.messages.map((message) => ({
      role: message.role, characters: JSON.stringify(message.content).length,
      sha256: sha(JSON.stringify(message.content)),
    })), firstTextMs, totalMs: Math.round(performance.now() - started), textChunks,
    usage, finishReason: await result.finishReason, answer });
  console.error(`${name}: complete, ${textChunks} text chunks`);
}
report.identicalWireRequests = report.cases[0].wireSha256 === report.cases[1].wireSha256;
console.log(JSON.stringify(report, null, 2));
