import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { loadTs, root } from './load-ts.mjs';

// Use the installed runtime's real response implementation, not a cookie shim.
const { NextResponse } = await import(pathToFileURL(path.join(root, 'node_modules/vinext/dist/shims/server.js')));
const { middleware } = loadTs(path.join(root, 'middleware.ts'), {'next/server': {NextResponse}});

test('public HTTP pages upgrade to HTTPS before displaying the login form', () => {
  for (const host of ['muyu.bar', 'telegram-rp-miniapp.847694983.workers.dev']) {
    for (const method of ['GET', 'HEAD']) {
      const response = middleware(new Request(`http://${host}/login?from=home`, {
        method, headers: {'X-Forwarded-Proto': 'https'},
      }));
      assert.equal(response.status, 308);
      assert.equal(response.headers.get('location'), `https://${host}/login?from=home`);
      assert.equal(response.headers.get('set-cookie'), null);
    }
  }
});

test('public HTTP credentials are rejected without consuming the body or setting a cookie', async () => {
  const request = new Request('http://muyu.bar/api/auth/email/verify', {method: 'POST', body: '{}'});
  const response = middleware(request);
  assert.equal(response.status, 400);
  assert.equal(request.bodyUsed, false);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match((await response.json()).error, /https:\/\/muyu.bar\/login/);
});

test('HTTPS login and Telegram requests pass through unchanged; local loopback remains usable', () => {
  for (const url of ['https://muyu.bar/api/chat', 'https://muyu.bar/api/auth/session', 'http://localhost:15543/login', 'http://127.0.0.1:15543/login', 'http://[::1]:15543/login']) {
    const request = new Request(url, {headers: {'Cookie': 'test=value', 'X-Telegram-Init-Data': 'test', 'X-Forwarded-Proto': 'http'}});
    const response = middleware(request);
    assert.equal(response.headers.get('x-middleware-next'), '1');
    assert.equal(response.headers.get('location'), null);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(request.headers.get('cookie'), 'test=value');
    assert.equal(request.headers.get('x-telegram-init-data'), 'test');
  }
});
