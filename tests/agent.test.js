// 에이전트용 입구 시험: 명령줄 도구(bin/)와 MCP 서버(mcp/).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, readdir, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { encodePNG } from '../server/png.js';
import { run, parseArgs } from '../bin/motion-workshop.js';
import { createServer, TOOLS } from '../mcp/server.js';
import { character } from './helpers.js';
import { loadProject } from '../core/project.js';
import { mockCandidates } from '../core/jobs.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let dir;
test.before(async () => { dir = await mkdtemp(join(tmpdir(), 'mw-agent-')); process.env.MW_WORKDIR = dir; });
test.after(async () => { delete process.env.MW_WORKDIR; await rm(dir, { recursive: true, force: true }); });

/* ---------- 명령줄 ---------- */

test('명령줄: 옵션 읽기', () => {
  assert.deepEqual(parseArgs(['job', 'start', 'a.json', '--part', '눈', '--mock', '--candidates=3']), { pos: ['job', 'start', 'a.json'], opt: { part: '눈', mock: true, candidates: '3' } });
  assert.throws(() => parseArgs(['preview', 'a.json', '--mode']), /값이 필요해요/);
});

test('명령줄: 새 작업부터 내보내기까지 (상대 경로는 MW_WORKDIR 기준)', async () => {
  await writeFile(join(dir, 'c.png'), encodePNG({ width: 96, height: 96, data: character(96, 96) }));
  assert.match((await run(['new', 'c.json', '--image', 'c.png'])).text, /작업 파일을 만들었어요/);
  await assert.rejects(run(['new', 'c.json', '--image', 'c.png']), /이미 있어요/);
  await assert.rejects(run(['new', 'c.txt', '--image', 'c.png']), /\.json/);
  const p = await run(['parts', 'c.json', '--set', '[{"name":"눈","shapes":[{"x":33,"y":35,"w":10,"h":10},{"x":53,"y":35,"w":10,"h":10}],"motion":"blink"}]', '--whole', 'bounce']);
  assert.equal(p.data.parts.length, 1); assert.equal(p.data.whole.motion, 'bounce');
  const pv = await run(['preview', 'c.json']);
  assert.ok(existsSync(pv.images[0]));
  const s = await run(['job', 'start', 'c.json', '--part', '눈', '--change', 'blink', '--mock']);
  const r = await run(['job', 'review', 'c.json', s.data.job]);
  assert.equal(r.data.best, 1);
  await run(['job', 'adopt', 'c.json', s.data.job, '1']);
  assert.match((await run(['status', 'c.json'])).text, /AI 프레임 눈 감음/);
  const e = await run(['export', 'c.json', '--format', 'webp', '--fps', '12', '--size', '48']);
  assert.ok(existsSync(join(dir, 'c.webp'))); assert.equal(e.data.frames, 24);
  assert.match((await run(['frame', 'rm', 'c.json', '--part', '눈'])).text, /blink로/);
  await assert.rejects(run(['fly', 'c.json']), /모르는 명령/);
  assert.match((await run(['--help'])).text, /mcp/);
});

test('명령줄: 실제 프로세스로 --json 결과와 오류 코드', async () => {
  const exec = (args) => new Promise((ok) => execFile(process.execPath, [join(ROOT, 'bin/motion-workshop.js'), ...args], { env: { ...process.env, MW_WORKDIR: dir } }, (err, stdout, stderr) => ok({ code: err ? err.code : 0, stdout, stderr })));
  const good = await exec(['new', 'tori.json', '--sample', 'tori', '--json']);
  assert.equal(good.code, 0); assert.equal(JSON.parse(good.stdout).data.parts.length, 4);
  const bad = await exec(['status', 'none.json']);
  assert.equal(bad.code, 1); assert.match(bad.stderr, /오류: 작업 파일을 읽지 못했어요/);
});

/* ---------- MCP ---------- */

function memoryServer() {
  const sent = [], srv = createServer((m) => sent.push(m));
  const call = async (msg) => { const n = sent.length; await srv.receive(JSON.stringify(msg)); return sent.slice(n); };
  return { call, sent, srv };
}

test('MCP: 인사, 도구 목록, 모르는 요청과 깨진 메시지', async () => {
  const { call } = memoryServer();
  const [init] = await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'motion-workshop');
  assert.match(init.result.instructions, /그림을 그리지 않고/); assert.match(init.result.instructions, /submit_layer/);
  const [old] = await call({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
  assert.match(old.result.protocolVersion, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(await call({ jsonrpc: '2.0', method: 'notifications/initialized' }), []);
  const [list] = await call({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  assert.deepEqual(list.result.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  for (const t of list.result.tools) { assert.equal(t.inputSchema.type, 'object'); assert.ok(t.description.length > 20); assert.equal(t.run, undefined); }
  assert.equal((await call({ jsonrpc: '2.0', id: 4, method: 'ping' }))[0].result && true, true);
  assert.equal((await call({ jsonrpc: '2.0', id: 5, method: 'resources/list' }))[0].error.code, -32601);
  assert.equal((await call({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'nope' } }))[0].error.code, -32602);
  assert.equal((await call('not a request'))[0].error.code, -32600);
  const { sent, srv } = memoryServer();
  await srv.receive('{broken');
  assert.equal(sent[0].error.code, -32700);
});

test('MCP: 도구를 불러 작업하고, 그림을 함께 돌려주고, 오류는 isError로', async () => {
  const { call } = memoryServer();
  await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  const tool = async (id, name, args) => (await call({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }))[0].result;
  const made = await tool(2, 'new_project', { project: 'm.json', sample: 'tori' });
  assert.ok(!made.isError, made.content[0].text); assert.equal(made.structuredContent.parts.length, 4);
  const pv = await tool(3, 'preview', { project: 'm.json', mode: 'parts' });
  assert.equal(pv.content[1].type, 'image'); assert.equal(pv.content[1].mimeType, 'image/png');
  assert.equal(Buffer.from(pv.content[1].data, 'base64').subarray(1, 4).toString(), 'PNG');
  const sp = await tool(4, 'set_parts', { project: 'm.json', parts: [{ name: '꼬리', speed: 2 }], whole_motion: 'float' });
  assert.ok(!sp.isError, sp.content[0].text);
  assert.equal(sp.structuredContent.whole.motion, 'float');
  const st = await tool(5, 'start_job', { project: 'm.json', part: '눈', change: 'blink', mock: true });
  assert.ok(!st.isError); assert.match(st.content[0].text, /cand-1\.png/);
  await mockCandidates(join(dir, 'm.json'), await loadProject(join(dir, 'm.json')), st.structuredContent.job); // 시험용 가짜 후보
  const rv = await tool(6, 'review_job', { project: 'm.json', job: st.structuredContent.job });
  assert.match(rv.content[0].text, /후보 1: 통과/); assert.equal(rv.content.filter((c) => c.type === 'image').length, 2);
  const ad = await tool(61, 'adopt_candidate', { project: 'm.json', job: st.structuredContent.job, candidate: 2 });
  assert.equal(ad.isError, true); assert.match(ad.content[0].text, /걸러졌어요/);
  const bad = await tool(7, 'status', { project: 'nothing.json' });
  assert.equal(bad.isError, true); assert.match(bad.content[0].text, /^오류:/);
  const old = memoryServer();
  await old.call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  const r = (await old.call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'status', arguments: { project: 'm.json' } } }))[0].result;
  assert.equal(r.structuredContent, undefined, '오래된 규약에는 structuredContent를 보내지 않음');
});

test('MCP: 실제 stdio 프로세스와 줄 단위로 주고받음 (표준 출력엔 MCP 메시지만)', async () => {
  const child = spawn(process.execPath, [join(ROOT, 'mcp/server.js')], { env: { ...process.env, MW_WORKDIR: dir }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'new_project', arguments: { project: 'stdio.json', sample: 'tori', overwrite: true } } });
  child.stdin.end();
  await new Promise((ok) => child.on('close', ok));
  const msgs = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(msgs.map((m) => m.id), [1, 2, 3]);
  assert.equal(msgs[0].result.protocolVersion, '2025-03-26');
  assert.equal(msgs[2].result.isError, undefined);
  assert.ok(existsSync(join(dir, 'stdio.json')));
});

/* ---------- 리뷰에서 나온 안전장치 ---------- */

test('MCP: params가 null이어도, 묶음 요청은 배열 응답으로, 내부 오류는 -32603', async () => {
  const { call } = memoryServer();
  const [pong] = await call({ jsonrpc: '2.0', id: 1, method: 'ping', params: null });
  assert.deepEqual(pong.result, {});
  const [list] = await call({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: null });
  assert.ok(list.result.tools.length > 3);
  const [batch] = await call([{ jsonrpc: '2.0', id: 3, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 4, method: 'nope' }]);
  assert.ok(Array.isArray(batch)); assert.deepEqual(batch.map((m) => m.id), [3, 4]); assert.equal(batch[1].error.code, -32601);
  assert.equal((await call([]))[0].error.code, -32600);
  // 도구 이름이 문자열이 아니어도 서버가 죽지 않아요
  const [odd] = await call({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: { toString: null } } });
  assert.ok(odd.error && [-32602, -32603].includes(odd.error.code));
});

test('내보내기: 확장자를 맞추고, 작업 파일과 다른 JSON을 덮어쓰지 않아요', async () => {
  await writeFile(join(dir, 'g.png'), encodePNG({ width: 64, height: 64, data: character(64, 64) }));
  await run(['new', 'g.json', '--image', 'g.png']);
  await assert.rejects(run(['export', 'g.json', '--format', 'webp', '--out', 'g.json']), /\.webp로 끝나야/);
  await assert.rejects(run(['export', 'g.json', '--format', 'sheet', '--out', 'g.webp']), /\.png로 끝나야/);
  await assert.rejects(run(['export', 'g.json', '--format', 'frames', '--out', 'g.json']), /\.json으로 끝나면 안 돼요/);
  await assert.rejects(run(['preview', 'g.json', '--out', 'g.jpg']), /\.png로 끝나야/);
  // g.png로 시트를 내면 옆 JSON이 g.json(작업 파일)이 되므로 막아요. 작업 파일은 그대로예요.
  const before = await readFile(join(dir, 'g.json'), 'utf8');
  await assert.rejects(run(['export', 'g.json', '--format', 'sheet', '--out', 'g.png']), /덮어쓰지 않았어요/);
  assert.equal(await readFile(join(dir, 'g.json'), 'utf8'), before);
  // 같은 이름으로 다시 내보내는 시트 설명 파일은 바꿔도 돼요
  await run(['export', 'g.json', '--format', 'sheet', '--out', 's.png', '--size', '32']);
  await run(['export', 'g.json', '--format', 'sheet', '--out', 's.png', '--size', '32']);
  // 프레임 폴더: 장 수가 줄면 남은 장면 파일만 지우고, 다른 파일은 둬요
  await run(['export', 'g.json', '--format', 'frames', '--out', 'fr', '--fps', '30', '--size', '24']);
  await writeFile(join(dir, 'fr', 'note.txt'), 'keep');
  const r = await run(['export', 'g.json', '--format', 'frames', '--out', 'fr', '--fps', '12', '--size', '24']);
  const left = (await readdir(join(dir, 'fr'))).filter((f) => f.startsWith('frame-'));
  assert.equal(left.length, r.data.frames); assert.ok(existsSync(join(dir, 'fr', 'note.txt')));
  // ~/ 는 홈 폴더로 풀어요
  const { resolvePath } = await import('../core/api.js');
  const home = process.env.HOME; process.env.HOME = dir;
  try { assert.equal(resolvePath('~/x.webp'), join(dir, 'x.webp')); assert.throws(() => resolvePath('~bob/x'), /전체 경로/); } finally { process.env.HOME = home; }
});

test('너무 큰 그림은 풀기 전에 거절하고, 망가진 AI 몸 그림은 기본 메우기로', async () => {
  const { decodeImage, build } = await import('../core/project.js');
  const fake = Buffer.alloc(40); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(fake); fake.writeUInt32BE(5000, 16); fake.writeUInt32BE(5000, 20);
  assert.throws(() => decodeImage(fake, '그림'), /너무 커요/);
  await writeFile(join(dir, 'h.png'), encodePNG({ width: 64, height: 64, data: character(64, 64) }));
  await run(['new', 'h.json', '--image', 'h.png']);
  await run(['parts', 'h.json', '--set', '[{"name":"눈","shapes":[{"x":20,"y":20,"w":10,"h":10}],"motion":"blink"}]']);
  const p = await loadProject(join(dir, 'h.json'));
  const { shapesKey } = await import('../web/js/layers.js');
  p.baseFill = 'data:image/png;base64,AAAA'; p.baseFillKey = shapesKey(p.layers);
  const b = build(p); assert.equal(b.aiBase, false); assert.equal(b.base.width, 64);
});

test('AI 작업: 부위는 이름 먼저, 숫자는 1부터; 후보 파일 이름과 맞춘 그림이 바뀌면 다시 검사', async () => {
  await writeFile(join(dir, 'k.png'), encodePNG({ width: 96, height: 96, data: character(96, 96) }));
  await run(['new', 'k.json', '--image', 'k.png']);
  await run(['parts', 'k.json', '--set', '[{"name":"꼬리","shapes":[{"x":5,"y":60,"w":20,"h":20}]},{"name":"눈","shapes":[{"x":33,"y":35,"w":10,"h":10}],"motion":"blink"}]']);
  const s = await run(['job', 'start', 'k.json', '--part', '2', '--change', 'blink', '--mock']);
  assert.match(s.text, /눈/);
  const jobDir = join(dir, 'k.jobs', s.data.job);
  // 이상한 이름과 바로가기는 검사하지 않아요
  await writeFile(join(jobDir, 'cand-0.png'), 'x'); await writeFile(join(jobDir, 'cand-1.png.png'), 'x');
  await symlink(join(dir, 'k.png'), join(jobDir, 'cand-7.png'));
  const r = await run(['job', 'review', 'k.json', s.data.job]);
  assert.ok(r.data.results.length >= 1); assert.ok(r.data.results.every((x) => x.index >= 1 && x.index <= 4));
  assert.equal(r.data.results.some((x) => x.index === 7 || x.index === 0), false);
  await writeFile(join(jobDir, 'cand-1.aligned.png'), encodePNG({ width: 96, height: 96, data: character(96, 96) }));
  await assert.rejects(run(['job', 'adopt', 'k.json', s.data.job, '1', '--force']), /다시 검사/);
});
