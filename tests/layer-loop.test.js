// 레이어 검사와 고치기 반복, AI 레이어 다시 그리기 작업 시험.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newProject, setParts, build, renderFrame, saveProject, loadProject, bodyFillMatches, summary } from '../core/project.js';
import { writeFile } from 'node:fs/promises';
import { encodePNG } from '../server/png.js';
import { getLayer, submitLayer } from '../core/api.js';
import { seenMask } from '../core/check.js';
import { checkProject, refineProject, lineFlaws, checkSheet } from '../core/check.js';
import { startJob, mockCandidates, reviewJob, adoptCandidate } from '../core/jobs.js';
import { sanitizeRedraw, sanitizeLayers, shapesKey } from '../web/js/layers.js';
import { blank, fillRect } from './helpers.js';
import { TOOLS } from '../mcp/server.js';
import { run } from '../bin/motion-workshop.js';

const W = 120, H = 120;
/** 초록 몸(짙은 외곽선) 오른쪽에 주황 팔이 붙은 그림 */
function army() {
  const img = blank(W, H);
  fillRect(img, W, 20, 20, 80, 100, [40, 30, 30]); fillRect(img, W, 23, 23, 77, 97, [140, 220, 138]);
  fillRect(img, W, 77, 40, 110, 54, [40, 30, 30]); fillRect(img, W, 77, 43, 107, 51, [240, 150, 60]);
  return { width: W, height: H, data: img };
}
const ARM = { name: '팔', shape: { x: 78, y: 37, w: 36, h: 20 }, motion: 'wave', pivot: [80, 47] };
const make = (parts = [ARM], whole = { motion: 'none' }) => { const { project } = newProject(army(), { name: '팔' }); setParts(project, parts, { whole }); return project; };

let dir;
test.before(async () => { dir = await mkdtemp(join(tmpdir(), 'mw-loop-')); });
test.after(async () => { await rm(dir, { recursive: true, force: true }); });

test('선 검사: 닫힌 외곽선에는 끝점이 없고, 끊긴 선에서 끝점을 찾아요', () => {
  const img = blank(60, 60); fillRect(img, 60, 10, 10, 50, 50, [30, 30, 30]); fillRect(img, 60, 13, 13, 47, 47, [200, 200, 200]);
  assert.equal(lineFlaws({ width: 60, height: 60, data: img }, 3).ends.length, 0);
  fillRect(img, 60, 28, 10, 33, 13, [200, 200, 200]); // 위쪽 선을 끊어요
  assert.ok(lineFlaws({ width: 60, height: 60, data: img }, 3).ends.length >= 2);
});

test('검사: 움직이지 않으면 흠이 없고, 몸 전체가 움직여도 원래 선 끝은 흠으로 치지 않아요', () => {
  const still = checkProject(make([{ ...ARM, motion: 'none' }]), { frames: 4 });
  assert.equal(still.score, 0); assert.equal(still.rest.added, 0); assert.equal(still.rest.lost, 0);
  // 끝이 열린 선(원래 그림의 끝점)을 둔 채 몸 전체를 띄워요
  const img = army(); fillRect(img.data, W, 30, 60, 60, 63, [30, 30, 30]);
  const { project } = newProject(img, { name: '선' }); setParts(project, [{ ...ARM, motion: 'none' }], { whole: { motion: 'float' } });
  const c = checkProject(project, { frames: 6 });
  assert.equal(c.layers[0].ends + c.body.ends, 0, '원래 선 끝은 움직임을 따라가요');
});

test('검사: 흠을 레이어별로 나누고 검사 그림을 만들어요', () => {
  const p = make(), c = checkProject(p, { frames: 6 });
  assert.equal(c.layers.length, 1); assert.equal(c.layers[0].name, '팔');
  assert.equal(c.score, c.layers[0].score + c.body.score);
  const sheet = checkSheet(p, c);
  assert.ok(sheet.width > 0 && sheet.height > 0);
});

test('고치기 반복: 점수가 나빠지지 않고, 고른 방법은 저장해도 그대로예요', async () => {
  const p = make(), r = refineProject(p, { frames: 4, rounds: 1 });
  assert.ok(r.after.score <= r.before.score);
  const f = join(dir, 'refine.json'); await saveProject(f, p);
  const q = await loadProject(f);
  assert.deepEqual(q.layers[0].redraw, p.layers[0].redraw);
});

test('자동 다듬기 설정: 없으면 잘라 낸 그대로이고, 예전 파일의 열쇠가 바뀌지 않아요', () => {
  assert.equal(sanitizeRedraw(undefined), false);
  assert.equal(sanitizeRedraw(false), false);
  assert.deepEqual(sanitizeRedraw({ seam: 'keep', smooth: 9 }), { smooth: 2, seam: 'keep' });
  const old = sanitizeLayers([{ name: 'a', shapes: [[[0, 0], [10, 0], [10, 10]]], motion: 'wave' }]);
  assert.equal(old.length, 1);
  assert.equal(shapesKey(old), shapesKey([{ ...old[0], redraw: undefined }]));
  assert.notEqual(shapesKey(old), shapesKey([{ ...old[0], redraw: { smooth: 1, seam: 'keep' } }]));
});

test('레이어 다시 그리기 작업: 재료를 만들고, 엉뚱한 그림은 거르고, 고른 그림을 레이어로 써요', async () => {
  const f = join(dir, 'arm.json'), p = make();
  await saveProject(f, p);
  await assert.rejects(startJob(f, make([{ ...ARM, motion: 'none' }]), { kind: 'layer', part: '팔' }), /움직이지 않는 부위/);
  const s = await startJob(f, p, { kind: 'layer', part: '팔', candidates: 2 });
  assert.ok(existsSync(s.files.part) && existsSync(s.files.hint));
  assert.match(s.instructions, /"팔" 레이어만/);
  await mockCandidates(f, p, s.job.id);
  const r = await reviewJob(f, p, s.job.id);
  const byIdx = Object.fromEntries(r.results.map((x) => [x.index, x]));
  assert.notEqual(byIdx[1].verdict, 'fail', byIdx[1].issues.join(' / '));
  assert.equal(byIdx[2].verdict, 'fail', '몸까지 그린 그림은 걸러요');
  assert.ok(existsSync(byIdx[1].compare));
  assert.equal(typeof byIdx[1].metrics.scoreAfter, 'number');
  const a = await adoptCandidate(f, p, s.job.id, 1, { acceptWarnings: true });
  assert.equal(a.kind, 'layer');
  assert.ok(p.layers[0].sprite && p.layers[0].redraw === false);
  const b = build(p);
  assert.equal(b.pieces.filter((q) => q.li === 0).length, 1); assert.ok(b.pieces[0].sprite);
  // 가만히 있을 때는 원래 그림과 거의 같아요
  const rest = renderFrame({ ...p, layers: p.layers.map((L) => ({ ...L, amt: 0 })), _built: b }, 0), src = p._img.data;
  let diff = 0; for (let i = 0; i < W * H; i++) if (Math.abs(rest.data[i * 4 + 3] - src[i * 4 + 3]) > 64) diff++;
  assert.ok(diff < 30, `다른 픽셀 ${diff}`);
  // 저장했다 다시 열어도 그대로, 모양을 바꾸면 다시 잘라 낸 조각으로
  await saveProject(f, p);
  const q = await loadProject(f);
  assert.ok(build(q).pieces.some((x) => x.sprite));
  setParts(q, [{ ...ARM, shape: { x: 78, y: 36, w: 36, h: 22 } }]);
  assert.equal(build(q).pieces.some((x) => x.sprite), false);
});

test('명령줄과 MCP: 레이어 검사와 고치기', async () => {
  const f = join(dir, 'cli.json'); await saveProject(f, make());
  const c = await run(['check', f, '--frames', '4']);
  assert.match(c.text, /검사 점수/); assert.ok(existsSync(c.images[0]));
  const r = await run(['refine', f, '--frames', '4', '--rounds', '1']);
  assert.match(r.text, /→/);
  assert.ok(JSON.parse(await readFile(f, 'utf8')).layers.length === 1);
  const names = TOOLS.map((t) => t.name);
  assert.ok(names.includes('check_layers') && names.includes('refine_layers'));
  assert.ok(TOOLS.find((t) => t.name === 'start_job').inputSchema.properties.kind.enum.includes('layer'));
});

/** 부르는 AI가 그린 것처럼: 팔만 관절 끝을 닫아 깨끗하게 그린 레이어 */
function cleanArm() {
  const img = blank(W, H);
  fillRect(img, W, 76, 40, 110, 54, [40, 30, 30]); fillRect(img, W, 79, 43, 107, 51, [240, 150, 60]);
  return encodePNG({ width: W, height: H, data: img });
}

test('부르는 AI가 그리기: get_layer로 재료를 받고, submit_layer로 넘기면 검사·비교·점수를 돌려주고, 나을 때만 넣어요', async () => {
  const f = join(dir, 'caller.json'); await saveProject(f, make());
  const g = await getLayer({ project: f, part: '팔' });
  assert.equal(g.data.kind, 'layer'); assert.ok(g.images.every((x) => existsSync(x)));
  assert.ok(g.data.kit && g.data.kit.line >= 1 && g.data.kit.pivot.length === 2);
  assert.match(g.text, /submit_layer/); assert.equal(typeof g.data.score.layer, 'number');
  // 몸까지 그린 그림은 걸러지고 넣지 않아요
  const bad = join(dir, 'bad.png'); await writeFile(bad, encodePNG(army()));
  const b = await submitLayer({ project: f, part: '팔', image: bad, adopt: true });
  assert.equal(b.data.verdict, 'fail'); assert.equal(b.data.adopted, false);
  assert.equal(b.data.job, g.data.job, '열린 작업에 이어서 넣어요');
  // 깨끗한 팔은 검사·움직임 비교·점수를 돌려주고, 나아졌을 때만 넣어요
  const good = join(dir, 'good.png'); await writeFile(good, cleanArm());
  const r = await submitLayer({ project: f, part: '팔', image: good, adopt: true, acceptWarnings: true });
  assert.notEqual(r.data.verdict, 'fail', r.data.issues.join(' / '));
  assert.equal(typeof r.data.metrics.scoreAfter, 'number'); assert.ok(existsSync(r.data.compare));
  assert.equal(r.data.candidate, 2);
  const saved = await loadProject(f);
  assert.equal(!!saved.layers[0].sprite, r.data.adopted);
  if (r.data.better && r.data.verdict === 'pass') assert.equal(r.data.adopted, true);
  // 작은 그림은 x, y로 놓을 자리를 줘요
  const small = join(dir, 'small.png'); const si = blank(36, 16); fillRect(si, 36, 0, 0, 36, 16, [40, 30, 30]); fillRect(si, 36, 3, 3, 33, 13, [240, 150, 60]);
  await writeFile(small, encodePNG({ width: 36, height: 16, data: si }));
  const sm = await submitLayer({ project: f, part: '팔', job: g.data.job, image: small, x: 75, y: 39 });
  assert.equal(sm.data.adopted, false, 'adopt가 없으면 넣지 않아요');
  await assert.rejects(submitLayer({ project: f, image: good }), /part|job/);
  const names = TOOLS.map((t) => t.name);
  assert.ok(names.includes('get_layer') && names.includes('submit_layer'));
});

test('몸 레이어 통째로: 그린 몸은 바로 비교되고, 통째로 그린 몸 표시(full)도 저장 열쇠로 인정돼요', async () => {
  const f = join(dir, 'body.json'), p = make(); await saveProject(f, p);
  const g = await getLayer({ project: f, part: '몸' });
  assert.equal(g.data.kind, 'fill'); assert.ok(existsSync(g.data.files.body) && existsSync(g.data.files.view));
  const r = await submitLayer({ project: f, part: '몸', image: g.data.files.body, adopt: true });
  assert.equal(r.data.metrics.scoreAfter, r.data.metrics.scoreBefore, '지금 몸 그대로면 점수가 같아요');
  assert.equal(r.data.adopted, false, '나아지지 않으면 넣지 않아요');
  const k = shapesKey(p.layers);
  p.baseFill = 'x'; p.baseFillKey = `full:${k}`; assert.equal(bodyFillMatches(p), true);
  p.baseFillKey = k; assert.equal(bodyFillMatches(p), true);
  p.baseFillKey = 'other'; assert.equal(bodyFillMatches(p), false);
  assert.equal(summary(p).usesAiBody, false);
});

test('보이는 곳(seen): 움직일 때 실제로 보이는 레이어 자리만 표시해요', () => {
  const p = make(), allowed = new Uint8Array(W * H);
  for (let y = 30; y < 64; y++) for (let x = 70; x < 118; x++) allowed[y * W + x] = 1;
  const seen = seenMask(p, 0, allowed, { frames: 6 });
  let n = 0, out = 0; for (let i = 0; i < W * H; i++) if (seen[i]) { n++; if (!allowed[i]) out++; }
  assert.ok(n > 100, `보이는 곳 ${n}`); assert.equal(out, 0, '허용한 곳 밖은 표시하지 않아요');
});

test('명령줄: layer get / layer submit', async () => {
  const f = join(dir, 'cli-layer.json'); await saveProject(f, make());
  const g = await run(['layer', 'get', f, '--part', '팔']);
  assert.match(g.text, /submit_layer/);
  const img = join(dir, 'cli-arm.png'); await writeFile(img, cleanArm());
  const s = await run(['layer', 'submit', f, '--part', '팔', '--image', img]);
  assert.match(s.text, /점수/); assert.equal(s.data.adopted, false);
});
