// 레이어 검사와 고치기 반복, AI 레이어 다시 그리기 작업 시험.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newProject, setParts, build, renderFrame, saveProject, loadProject } from '../core/project.js';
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
