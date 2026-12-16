import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/server.js';
import { readConfig } from '../server/config.js';
import { encodePNG, toDataUrl } from '../server/png.js';
import { character, rectMask } from './helpers.js';

const W = 96, H = 96;
const png = (d) => toDataUrl(encodePNG({ width: W, height: H, data: d }));
const edit = rectMask(W, H, 30, 32, 66, 48), m = new Uint8ClampedArray(W * H * 4);
for (let i = 0; i < W * H; i++) m[i * 4 + 3] = edit[i] ? 0 : 255;

let server, base;
test.before(async () => {
  server = http.createServer(createApp({ cfg: { ...readConfig({}), port: 0 }, log: {} }));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('화면 파일을 보여 주고 보안 헤더를 붙임', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /html/);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await fetch(base + '/js/app.js')).status, 200);
  assert.equal((await fetch(base + '/samples/presets.json')).status, 200);
});

test('web 폴더 밖 파일은 못 봄', async () => {
  for (const p of ['/../server/config.js', '/%2e%2e/server/config.js', '/..%2f..%2fpackage.json', '/%00', '/nope.html']) {
    const r = await fetch(base + p); assert.ok([400, 403, 404].includes(r.status), `${p} → ${r.status}`);
  }
});

test('다른 사이트나 이상한 Host에서 온 요청은 거절', async () => {
  assert.equal((await post('/api/generate', {}, { origin: 'https://evil.example' })).status, 403);
  const r = await new Promise((ok) => http.get({ host: '127.0.0.1', port: server.address().port, path: '/api/providers', headers: { host: 'evil.example' } }, ok));
  assert.equal(r.statusCode, 403); r.resume();
});

test('서비스 목록에는 키가 없음', async () => {
  const d = await (await fetch(base + '/api/providers')).json();
  assert.deepEqual(d.providers.map((p) => p.id), ['mock'], 'MCP 전용: 키 방식 생성기는 꺼 둠'); assert.equal(d.mcp, true);
  assert.equal(d.providers.find((p) => p.id === 'mock').ready, true);
  assert.equal(d.review.ready, false); assert.doesNotMatch(JSON.stringify(d), /key/i);
});

test('잘못된 요청은 알맞은 오류', async () => {
  assert.equal((await fetch(base + '/api/generate', { method: 'POST', body: 'x' })).status, 415);
  assert.equal((await fetch(base + '/api/generate')).status, 405);
  assert.equal((await post('/api/generate', { provider: 'openai', kind: 'fill' })).status, 400);
  assert.equal((await post('/api/generate', { provider: 'mock', kind: 'dance' })).status, 400);
  assert.equal((await post('/api/generate', { provider: 'mock', kind: 'frame', image: png(character()), mask: png(m), hint: png(m) })).status, 400, '바꿀 모습이 없음');
  assert.equal((await post('/api/generate', { provider: 'mock', kind: 'fill', image: 'data:text/html,hi', mask: png(m), hint: png(m) })).status, 400);
  assert.equal((await post('/api/nothing', {})).status, 404);
});

test('연습용 생성기로 후보 받기, 검토는 키가 없으면 꺼짐', async () => {
  const r = await post('/api/generate', { provider: 'mock', kind: 'frame', request: '눈 감기', parts: ['눈'], n: 9, image: png(character()), mask: png(m), hint: png(m) });
  assert.equal(r.status, 200); const d = await r.json();
  assert.equal(d.candidates.length, 4, '후보는 많아야 4개'); assert.match(d.candidates[0], /^data:image\/png;base64,/);
  const v = await (await post('/api/review', { kind: 'frame' })).json();
  assert.equal(v.available, false);
});

test('예상 못 한 오류는 원래 메시지를 보내지 않음', async () => {
  const app = createApp({ cfg: { ...readConfig({}), port: 0 }, log: {} });
  const res = { headersSent: false, writeHead(s, h) { this.status = s; }, end(d) { this.body = String(d); }, on() {} };
  const req = { url: '/api/providers', method: 'GET', get headers() { throw new Error('Bearer sk-secret-123 is invalid'); } };
  await app(req, res);
  assert.equal(res.status, 500); assert.doesNotMatch(res.body, /sk-secret/);
});
