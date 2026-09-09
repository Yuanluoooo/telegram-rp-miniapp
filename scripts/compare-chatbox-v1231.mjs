import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { streamText } from 'ai';

// Offline only. All source reads are from the public release tag. All model
// responses below are synthetic and the fetch seam cannot access a network.
const scratch = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(scratch, '../..');
const repo = process.env.CHATBOX_SOURCE_DIR || path.join(workspace, 'chatbox-reference');
const app = path.join(workspace, 'telegram-rp-miniapp');
const appRequire = createRequire(path.join(app, 'package.json'));
const ts = appRequire('typescript');
const tag = 'v1.23.1';
const readTag = (file) => execFileSync('git', ['show', `${tag}:${file}`], { cwd: repo, encoding: 'utf8' });
const notReached = () => { throw new Error('An out-of-scope image/tool branch was reached'); };
function evaluate(source, imports = {}) {
  const output = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText;
  const loadedModule = { exports: {} };
  compileFunction(output, ['require', 'module', 'exports'])((id) => {
    if (Object.hasOwn(imports, id)) return imports[id];
    throw new Error(`Unmocked import: ${id}`);
  }, loadedModule, loadedModule.exports);
  return loadedModule.exports;
}
function select(file, names) {
  const source = readTag(file);
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  return ast.statements.filter((s) => names.includes(s.name?.text))
    .map((s) => s.getFullText(ast)).join('\n');
}
const messageModule = evaluate(readTag('src/shared/utils/message.ts'), {
  lodash: { cloneDeep: structuredClone, assign: Object.assign,
    omit: (value, ...keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key))) },
  './word_count': { countWord: notReached },
});
const reminders = evaluate(readTag('src/shared/utils/system-reminder.ts'));
const metadata = evaluate(readTag('src/shared/models/provider-part-metadata.ts'));
const converter = evaluate(readTag('src/shared/services/model-message-converter.ts'), {
  lodash: { compact: (items) => items.filter(Boolean) },
  '../models/provider-part-metadata': metadata,
  '../tool-result-image': { DEFAULT_TOOL_RESULT_IMAGE_INLINE_LIMIT: 4, getToolResultImageReference: notReached },
  '../tools/view-image': {},
  '../utils/message': messageModule,
});
// Selected upstream declarations need their own imported lexical bindings.
const promptModule = evaluate(`
const { cloneMessage, getMessageText } = require('message');
const { formatTimestampWithZone, SYSTEM_REMINDER_PROMPT_INSTRUCTION } = require('reminders');
const dayjs = () => ({ valueOf: () => Date.now() });
${select('src/renderer/packages/model-calls/message-utils.ts', ['buildModelSystemPrompt', 'injectModelSystemPrompt'])}
`, { message: messageModule, reminders });
const deepseekUtils = evaluate(readTag('src/shared/models/utils/deepseek.ts'));
const providerEnum = evaluate(select('src/shared/types/provider.ts', ['ModelProviderEnum']));
const replay = evaluate(`
const { ModelProviderEnum } = require('enum');
const { isDeepSeekReasoningModel } = require('deepseek');
const usesBedrockConverseProtocol = () => false;
${select('src/shared/utils/reasoning-control.ts', [
  'usesOpenAICompatibleReasoningHistory', 'shouldPreserveDeepSeekReasoning', 'resolveReasoningReplayPolicy',
])}
`, { enum: providerEnum, deepseek: deepseekUtils });
let captured;
const captureFetch = async (url, init) => {
  assert.equal(String(url), 'https://api.deepseek.com/chat/completions');
  captured = JSON.parse(init.body);
  const event = { id: 'fixture', object: 'chat.completion.chunk', created: 1,
    model: 'deepseek-v4-flash', choices: [{ index: 0, delta: { content: 'Room B.' }, finish_reason: 'stop' }] };
  return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
};
let providerFetch = captureFetch;
export function setProviderFetch(fetcher) { providerFetch = fetcher; }
class BaseModel {
  constructor(options, dependencies) { this.options = options; this.dependencies = dependencies; }
  isSupportVision() { return false; }
  isSupportToolUse() { return true; }
}
const DeepSeek = evaluate(readTag('src/shared/providers/definitions/models/deepseek.ts'), {
  '@ai-sdk/deepseek': { createDeepSeek: (options) => createDeepSeek({ ...options, fetch: providerFetch }) },
  '@ai-sdk/openai-compatible': { createOpenAICompatible: notReached },
  '../../../models/abstract-ai-sdk': BaseModel,
  '../../../models/errors': { ApiError: Error },
  '../../../models/openai-compatible': { getOpenAICompatibleProviderOptionsKey: notReached },
  '../../../models/utils/deepseek': deepseekUtils,
}).default;

process.env.TZ = 'UTC';
const now = Date.UTC(2026, 8, 2, 12, 0, 0);
const modelId = 'deepseek-v4-flash';
const system = 'Act as a museum guide.';
const card = 'Name: Guide. Explain exhibits clearly.';
const answer = 'Here is the museum map.';
const user = 'Which room is next?';
const make = (role, text, id) => ({ role, id, timestamp: now,
  contentParts: [{ type: 'text', text }] });
const raw = [make('system', system, 'system'), make('user', card, 'card'),
  { ...make('assistant', answer, 'answer'), contentParts: [
    { type: 'reasoning', text: 'Synthetic fixture rationale.',
      providerMetadata: { deepseek: { discardedTestMetadata: 'not sent' } } },
    { type: 'text', text: answer },
  ] }, make('user', user, 'current')];
const runtime = promptModule.buildModelSystemPrompt(modelId, '', {
  conversationStartedAt: now, conversationStartUtcOffsetMinutes: 0,
});
const sequenced = messageModule.sequenceMessages(reminders.insertTimeGapReminders(
  promptModule.injectModelSystemPrompt(modelId, raw, '', 'system', runtime),
  { anchorTimestamp: now, now },
));
const replayPolicy = replay.resolveReasoningReplayPolicy('deepseek', { modelId, apiStyle: 'openai' });
const core = await converter.convertToModelMessages(sequenced, notReached, {
  modelSupportVision: false, ...replayPolicy,
});
const upstream = new DeepSeek({ apiKey: 'test-only', model: { modelId } }, {});
const settings = upstream.getCallSettings({});
const result = streamText({ model: upstream.getChatModel({}), messages: core, ...settings, maxRetries: 0 });
await result.consumeStream();
const referenceBody = captured;

const { loadTs } = await import(pathToFileURL(path.join(app, 'tests/load-ts.mjs')).href);
const { buildChatboxMessages } = loadTs(path.join(app, 'lib/chatbox-request.ts'));
const buildAppCore = (reasoning) => buildChatboxMessages({ systemPrompt: system, characterCard: card, greeting: answer,
  history: [{ role: 'user', kind: 'character_card', content: card, createdAt: now / 1000 },
    { role: 'assistant', content: answer, reasoning, createdAt: now / 1000 }],
  userMessage: user, model: modelId, now });
const appStreamText = appRequire('ai').streamText;
const appCreateDeepSeek = appRequire('@ai-sdk/deepseek').createDeepSeek;
const appResult = appStreamText({ model: appCreateDeepSeek({ apiKey: 'test-only', fetch: captureFetch }).chat(modelId),
  messages: buildAppCore(undefined), maxRetries: 0 });
await appResult.consumeStream();
const appBody = captured;
const fixedResult = appStreamText({ model: appCreateDeepSeek({ apiKey: 'test-only', fetch: captureFetch }).chat(modelId),
  messages: buildAppCore('Synthetic fixture rationale.'), maxRetries: 0 });
await fixedResult.consumeStream();
const preservedAppBody = captured;
const sha = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const summary = (body) => ({ keys: Object.keys(body), sha256: sha(body),
  messages: body.messages.map((m) => ({ role: m.role, contentSha256: sha(m.content),
    reasoningChars: m.reasoning_content?.length, fields: Object.keys(m) })) });
assert.equal(referenceBody.messages[2].reasoning_content, 'Synthetic fixture rationale.');
assert.equal(appBody.messages[2].reasoning_content, '');
assert.equal(JSON.stringify(referenceBody).includes('discardedTestMetadata'), false);
const normalizedReference = structuredClone(referenceBody);
normalizedReference.messages[2].reasoning_content = '';
assert.deepEqual(normalizedReference, appBody);
assert.deepEqual(referenceBody, preservedAppBody);
process.env.TZ = 'Asia/Shanghai';
const lateNow = now + 3_600_000;
const offset = 480;
const timedRaw = structuredClone(raw);
timedRaw.at(-1).timestamp = lateNow;
const timedRuntime = promptModule.buildModelSystemPrompt(modelId, '', {
  conversationStartedAt: now, conversationStartUtcOffsetMinutes: offset,
});
const timedSequence = messageModule.sequenceMessages(reminders.insertTimeGapReminders(
  promptModule.injectModelSystemPrompt(modelId, timedRaw, '', 'system', timedRuntime),
  { anchorTimestamp: now, now: lateNow },
));
const timedCore = await converter.convertToModelMessages(timedSequence, notReached, {
  modelSupportVision: false, ...replayPolicy,
});
await streamText({ model: upstream.getChatModel({}), messages: timedCore, ...settings, maxRetries: 0 }).consumeStream();
const timedReferenceBody = captured;
const timedAppCore = buildChatboxMessages({ systemPrompt: system, characterCard: card, greeting: answer,
  history: [{ role: 'user', kind: 'character_card', content: card, createdAt: now / 1000 },
    { role: 'assistant', content: answer, reasoning: 'Synthetic fixture rationale.', createdAt: now / 1000 }],
  userMessage: user, model: modelId, now: lateNow, utcOffsetMinutes: offset });
await appStreamText({ model: appCreateDeepSeek({ apiKey: 'test-only', fetch: captureFetch }).chat(modelId),
  messages: timedAppCore, maxRetries: 0 }).consumeStream();
assert.deepEqual(timedReferenceBody, captured);
console.log(JSON.stringify({ tag, commit: execFileSync('git', ['rev-parse', tag], { cwd: repo, encoding: 'utf8' }).trim(),
  versions: { upstreamAi: createRequire(import.meta.url)('ai/package.json').version,
    appAi: appRequire('ai/package.json').version, deepseek: appRequire('@ai-sdk/deepseek/package.json').version },
  replayPolicy, upstreamCallSettingsKeys: Object.keys(settings).filter((key) => settings[key] !== undefined),
  upstream: summary(referenceBody), app: summary(appBody),
  onlyDifference: 'messages[2].reasoning_content: 28 synthetic chars versus empty string',
  hiddenMetadataForwarded: false, afterNormalizingReasoningBodiesIdentical: true,
  appWithStoredReasoningMatchesTagExactly: true,
  shanghaiOffsetWithOneHourGapMatchesTagExactly: true,
  scope: 'Tagged real sequencing, prompt injection, converter, replay policy and DeepSeek provider. No-tools/no-memory conditions fixed; full UI harness and model base class host dependencies not executed.'
}, null, 2));

export { converter, promptModule, messageModule, reminders, replayPolicy, DeepSeek };
