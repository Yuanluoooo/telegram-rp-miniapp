import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { root } from './load-ts.mjs';

function loginHarness() {
  const slots = []; let cursor = 0;
  const react = {
    useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
    useEffect() { cursor++; },
  };
  const jsx = (type, props) => ({type, props});
  const compiled = ts.transpileModule(readFileSync(path.join(root, 'app/login/email-login.tsx'), 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX},
  }).outputText;
  const loaded = {exports: {}};
  compileFunction(compiled, ['require', 'module', 'exports'])(specifier => {
    if (specifier === 'react') return react;
    if (specifier === 'react/jsx-runtime') return {jsx, jsxs: jsx};
    return new Proxy({}, {get: (_, name) => String(name)});
  }, loaded, loaded.exports);
  function render() { cursor = 0; return loaded.exports.EmailLogin(); }
  function nodes(tree) {
    if (tree == null || typeof tree !== 'object') return [];
    if (Array.isArray(tree)) return tree.flatMap(nodes);
    return [tree, ...nodes(tree.props?.children)];
  }
  return {render, nodes, find: predicate => nodes(render()).find(predicate)};
}

async function fillCode(h) {
  h.find(n => n.props?.id === 'login-email').props.onChange({target: {value: 'reader@example.test'}});
  await h.find(n => n.type === 'form').props.onSubmit({preventDefault() {}});
  h.find(n => n.props?.id === 'login-code').props.onChange('123456');
}

for (const scenario of ['success', 'cookie-missing', 'session-error', 'wrong-account', 'invalid-code']) {
  test(`email login confirms the browser session before navigation: ${scenario}`, async () => {
    const oldFetch = globalThis.fetch, oldWindow = globalThis.window;
    const navigations = []; let verifies = 0, confirms = 0, recovered = false;
    globalThis.window = {location: {replace: url => navigations.push(url)}};
    globalThis.fetch = async (url, init) => {
      assert.equal(init.credentials, 'include');
      if (url === '/api/auth/email/request') return Response.json({requestId: 'challenge', retryAfter: 60});
      if (url === '/api/auth/email/verify') {
        verifies++;
        return scenario === 'invalid-code' ? Response.json({error: '验证码无效'}, {status: 400}) : Response.json({ok: true, userId: 'email:a'});
      }
      assert.equal(url, '/api/auth/session'); confirms++;
      assert.equal(init.cache, 'no-store');
      assert.equal(init.headers, undefined, 'do not attach Telegram credentials to email-session confirmation');
      if (!recovered && scenario === 'session-error') return Response.json({error: 'Temporary failure'}, {status: 503});
      if (!recovered && scenario === 'cookie-missing') return Response.json({authenticated: false, viewer: null});
      return Response.json({authenticated: true, viewer: {id: !recovered && scenario === 'wrong-account' ? 'email:b' : 'email:a', authMethod: 'email'}});
    };
    try {
      const h = loginHarness(); await fillCode(h);
      await h.find(n => n.type === 'form').props.onSubmit({preventDefault() {}});
      assert.equal(verifies, 1);
      if (scenario === 'success') {
        assert.deepEqual(navigations, ['/']); assert.equal(confirms, 1);
      } else {
        assert.deepEqual(navigations, []);
        const error = h.find(n => n.props?.role === 'alert').props.children;
        if (scenario === 'invalid-code') { assert.equal(confirms, 0); assert.match(error, /验证码无效/); }
        else {
          assert.equal(confirms, 1);
          assert.ok(h.find(n => n.props?.children === '重新确认登录'));
          if (scenario === 'cookie-missing') assert.match(error, /Cookie/);
          if (scenario === 'wrong-account') assert.match(error, /账号已切换/);
          recovered = true;
          await h.find(n => n.type === 'form').props.onSubmit({preventDefault() {}});
          assert.equal(verifies, 1, 'a successful one-time code is never submitted twice');
          assert.equal(confirms, 2);
          assert.deepEqual(navigations, ['/']);
        }
      }
    } finally { globalThis.fetch = oldFetch; globalThis.window = oldWindow; }
  });
}
