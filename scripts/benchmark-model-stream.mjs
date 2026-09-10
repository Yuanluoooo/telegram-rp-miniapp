// Offline only: provider responses, credentials, character and prompt are synthetic.
// Compare the old installed SDK with the production adapter in the same process.
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadTs, root } from '../tests/load-ts.mjs';
import { sdkReply, frame, responseFromChunks } from '../tests/helpers/deepseek-reference.mjs';

const config = { modelApiKey: 'synthetic-only', modelBaseUrl: 'https://provider.test', modelName: 'deepseek-v4-pro' };
const prompt = 'Explain museum exhibits accurately.';
const character = { id: 'museum', name: 'Guide', systemPrompt: 'A museum guide.', greeting: 'Welcome.' };
const input = 'Describe the map.';
const { generateCharacterReply } = loadTs(path.join(root, 'lib/model.ts'), {
  '@/lib/database': { getRuntimeConfig: () => config }, '@/lib/system-prompt': { GLOBAL_SYSTEM_PROMPT: prompt },
});
const { buildChatboxMessages } = loadTs(path.join(root, 'lib/chatbox-request.ts'));
const encoder = new TextEncoder();
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const round = (value) => Math.round(value * 1000) / 1000;
const nativeFetch = globalThis.fetch;
let chunks;
globalThis.fetch = async (url, init) => {
  assert.equal(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url, 'https://provider.test/chat/completions');
  assert.equal(JSON.parse(init.body).model, config.modelName);
  return responseFromChunks(chunks);
};
const implementations = {
  sdk: (options) => sdkReply(config, buildChatboxMessages({ systemPrompt: prompt,
    characterCard: character.systemPrompt, greeting: character.greeting, history: [], userMessage: input, model: config.modelName }), options),
  native: (options) => generateCharacterReply(character, [], input, options),
};
async function sample(run, count, repeats) {
  const cpuStart = process.cpuUsage();
  const wallStart = performance.now();
  for (let repeat = 0; repeat < repeats; repeat++) {
    let progress = 0; let deltas = 0; let chars = 0;
    const result = await run({ signal: new AbortController().signal,
      onProgress: () => { progress++; Date.now(); },
      onEvent: (event) => { if (event.type === 'delta') { deltas++; chars += event.text.length; } },
    });
    assert.equal(result.content, 'exhibit '.repeat(count / 2));
    assert.equal(result.reasoning, 'compare '.repeat(count / 2));
    assert.equal(progress, count);
    assert.equal(deltas, count / 2);
    assert.equal(chars, count / 2 * 8);
  }
  const cpu = process.cpuUsage(cpuStart);
  return { cpuMs: (cpu.user + cpu.system) / 1000 / repeats, wallMs: (performance.now() - wallStart) / repeats };
}
try {
  console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
    scope: 'Offline model processing, includes assertions; not Cloudflare CPU billing. 2 warmups, 5 alternating batches of 5 calls.' }));
  for (const count of [1000, 5000, 10000]) for (const group of [1, 8]) {
    const events = Array.from({ length: count }, (_, i) => frame(i < count / 2
      ? { reasoning_content: 'compare ' } : { content: 'exhibit ' }));
    events.push(frame({}, 'stop'), 'data: [DONE]\n\n');
    chunks = [];
    for (let i = 0; i < events.length; i += group) chunks.push(encoder.encode(events.slice(i, i + group).join('')));
    const results = { sdk: [], native: [] };
    for (const run of Object.values(implementations)) await sample(run, count, 2);
    for (let batch = 0; batch < 5; batch++) {
      const order = batch % 2 ? ['native', 'sdk'] : ['sdk', 'native'];
      for (const name of order) results[name].push(await sample(implementations[name], count, 5));
    }
    const summary = Object.fromEntries(Object.entries(results).map(([name, samples]) => [name, {
      cpuMs: round(median(samples.map((value) => value.cpuMs))), wallMs: round(median(samples.map((value) => value.wallMs))),
    }]));
    console.log(JSON.stringify({ events: count, eventsPerChunk: group, ...summary,
      cpuSpeedup: round(summary.sdk.cpuMs / summary.native.cpuMs), wallSpeedup: round(summary.sdk.wallMs / summary.native.wallMs) }));
  }
} finally { globalThis.fetch = nativeFetch; }
