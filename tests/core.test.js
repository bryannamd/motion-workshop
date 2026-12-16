// 화면 없이 돌아가는 엔진(core/) 시험: PNG 읽기, WebP 쓰기, 부위, 그리기, AI 작업, 내보내기.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, utimes } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { decodePNG, encodePNG } from '../server/png.js';
import { encodeVP8L, encodeWebP } from '../core/vp8l.js';
import { resize, alphaBBox } from '../core/raster.js';
import { newProject, saveProject, loadProject, setParts, shapeToPolygon, renderFrame, renderSized, summary, decodeImage } from '../core/project.js';
import { startJob, reviewJob, adoptCandidate, mockCandidates, alignCandidate, listJobs } from '../core/jobs.js';
import { exportAnimation } from '../core/export.js';
import { decodeVP8L, vp8lChunks } from './vp8l-decode.js';
import { character } from './helpers.js';

const W = 96, H = 96;
let dir;
test.before(async () => { dir = await mkdtemp(join(tmpdir(), 'mw-core-')); });
test.after(() => rm(dir, { recursive: true, force: true }));

/* ---------- PNG 여러 형식 ---------- */

function rawPng({ width, height, type, depth, rows, plte, trns }) {
  const chunk = (id, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(id, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(crc32(Buffer.concat([Buffer.from(id, 'latin1'), data])) >>> 0, 8 + data.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = depth; ihdr[9] = type;
  const raw = Buffer.concat(rows.map((r) => Buffer.concat([Buffer.from([0]), Buffer.from(r)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), ...(plte ? [chunk('PLTE', Buffer.from(plte))] : []), ...(trns ? [chunk('tRNS', Buffer.from(trns))] : []), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('PNG: 팔레트(투명 포함), 2비트 팔레트, 16비트 RGBA, 회색을 읽음', () => {
  const pal = decodePNG(rawPng({ width: 2, height: 1, type: 3, depth: 8, rows: [[0, 1]], plte: [255, 0, 0, 0, 0, 255], trns: [0] }));
  assert.deepEqual([...pal.data], [255, 0, 0, 0, 0, 0, 255, 255]);
  const p2 = decodePNG(rawPng({ width: 4, height: 1, type: 3, depth: 2, rows: [[0b00011011]], plte: [0, 0, 0, 10, 10, 10, 20, 20, 20, 30, 30, 30] }));
  assert.deepEqual([0, 1, 2, 3].map((i) => p2.data[i * 4]), [0, 10, 20, 30]);
  const p16 = decodePNG(rawPng({ width: 1, height: 1, type: 6, depth: 16, rows: [[0x12, 0x34, 0xab, 0xcd, 0xff, 0x00, 0x80, 0x00]] }));
  assert.deepEqual([...p16.data], [0x12, 0xab, 0xff, 0x80]);
  const g = decodePNG(rawPng({ width: 2, height: 1, type: 0, depth: 8, rows: [[7, 200]], trns: [0, 7] }));
  assert.deepEqual([...g.data], [7, 7, 7, 0, 200, 200, 200, 255]);
});

test('PNG가 아닌 그림은 알기 쉬운 오류', () => {
  assert.throws(() => decodeImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8])), /JPEG.*PNG로/);
});

/* ---------- WebP (무손실) ---------- */

function noise(w, h, seed) { let s = seed; const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < d.length; i++) { s = (s * 1103515245 + 12345) >>> 0; d[i] = s >>> 24; } return { width: w, height: h, data: d }; }
function sameVisible(a, b) { for (let i = 0; i < a.width * a.height; i++) { if (a.data[i * 4 + 3] === 0) { if (b.data[i * 4 + 3] !== 0) return false; continue; } for (let c = 0; c < 4; c++) if (a.data[i * 4 + c] !== b.data[i * 4 + c]) return false; } return true; }

test('VP8L: 여러 크기와 그림을 한 픽셀도 다르지 않게 저장', () => {
  const flat = { width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4).fill(200) };
  const empty = { width: 5, height: 3, data: new Uint8ClampedArray(60) };
  for (const im of [noise(1, 1, 1), noise(37, 23, 2), noise(300, 7, 3), flat, empty, { width: W, height: H, data: character(W, H) }]) {
    const back = decodeVP8L(encodeVP8L(im));
    assert.equal(back.width, im.width); assert.equal(back.height, im.height);
    assert.ok(sameVisible(im, back), `${im.width}x${im.height}`);
  }
  const file = encodeWebP(noise(9, 9, 4));
  assert.equal(Buffer.from(file).toString('latin1', 0, 4), 'RIFF');
  assert.equal(vp8lChunks(file).length, 1);
});

test('VP8L: 같은 무늬가 되풀이되면 작게 줄어듦', () => {
  const tile = noise(16, 16, 5), big = { width: 256, height: 64, data: new Uint8ClampedArray(256 * 64 * 4) };
  for (let y = 0; y < 64; y++) for (let x = 0; x < 256; x++) big.data.set(tile.data.subarray(((y % 16) * 16 + (x % 16)) * 4, ((y % 16) * 16 + (x % 16)) * 4 + 4), (y * 256 + x) * 4);
  const bytes = encodeVP8L(big);
  assert.ok(bytes.length < 256 * 64, `${bytes.length}바이트`);
  assert.ok(sameVisible(big, decodeVP8L(bytes)));
});

/* ---------- 크기 맞추기 ---------- */

test('resize: 줄이면 평균, 같은 크기면 그대로', () => {
  const im = { width: 4, height: 2, data: new Uint8ClampedArray([0, 0, 0, 255, 100, 100, 100, 255, 0, 0, 0, 255, 100, 100, 100, 255, 0, 0, 0, 255, 100, 100, 100, 255, 0, 0, 0, 255, 100, 100, 100, 255]) };
  const half = resize(im, 2, 1);
  assert.deepEqual([half.data[0], half.data[3]], [50, 255]);
});

test('후보 맞추기: 두 배 크기와 정사각형 여백을 원래 자리로, 비율이 다르면 거절', () => {
  const W2 = 80, H2 = 40, orig = { width: W2, height: H2, data: new Uint8ClampedArray(W2 * H2 * 4) };
  for (let y = 10; y < 30; y++) for (let x = 20; x < 60; x++) orig.data.set([200, 50, 50, 255], (y * W2 + x) * 4);
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1); // 키웠다 줄이면 가장자리가 1픽셀쯤 번질 수 있어요
  const big = resize(orig, 160, 80), back = alignCandidate(big, W2, H2);
  assert.ok(near(alphaBBox(back), alphaBBox(orig)), String(alphaBBox(back)));
  const sq = { width: 80, height: 80, data: new Uint8ClampedArray(80 * 80 * 4) }; // 가운데에 넣은 정사각형
  for (let y = 0; y < H2; y++) sq.data.set(orig.data.subarray(y * W2 * 4, (y + 1) * W2 * 4), ((y + 20) * 80) * 4);
  assert.deepEqual(alphaBBox(alignCandidate(sq, W2, H2)), alphaBBox(orig));
  assert.throws(() => alignCandidate({ width: 30, height: 90, data: new Uint8ClampedArray(30 * 90 * 4) }, W2, H2), /비율/);
});

/* ---------- 작업 파일과 그리기 ---------- */

const charImg = () => ({ width: W, height: H, data: character(W, H) });

test('모양 바꾸기: 사각형, 타원, 점 목록', () => {
  assert.deepEqual(shapeToPolygon({ x: 1, y: 2, w: 3, h: 4 }), [[1, 2], [4, 2], [4, 6], [1, 6]]);
  const e = shapeToPolygon({ cx: 50, cy: 50, rx: 10, ry: 5 });
  assert.ok(e.length >= 16 && e.every(([x, y]) => Math.abs(((x - 50) / 10) ** 2 + ((y - 50) / 5) ** 2 - 1) < 1e-9));
  assert.throws(() => shapeToPolygon({ a: 1 }), /모양은/);
});

test('부위 정하기와 그리기: 움직이면 부위 자리가 바뀌고, 저장했다 다시 열어도 같음', async () => {
  const { project } = newProject(charImg(), { name: '시험' });
  setParts(project, [{ name: '점', shape: { x: 52, y: 34, w: 12, h: 12 }, motion: 'wave', amt: 2, speed: 1, pivot: [58, 46] }], { whole: { motion: 'none' } });
  const a = renderFrame(project, 0), b = renderFrame(project, 0.25);
  let diff = 0; for (let i = 0; i < a.data.length; i++) diff += Math.abs(a.data[i] - b.data[i]);
  assert.ok(diff > 1000, '팔이 움직여서 장면이 달라져야 해요');
  const path = join(dir, 'p.json'); await saveProject(path, project);
  const again = await loadProject(path);
  assert.deepEqual(summary(again), summary(project));
  assert.ok(sameVisible(renderFrame(again, 0.25), b));
  assert.deepEqual(renderSized(again, 0, { w: 48, h: 48, bg: '#ffffff' }).data.slice(0, 4), new Uint8ClampedArray([255, 255, 255, 255]));
  assert.throws(() => setParts(again, [{ name: '' }]), /name/);
  assert.throws(() => setParts(again, [{ name: '없음' }]), /모양/);
});

/* ---------- AI 작업 ---------- */

async function freshProject(name) {
  const { project } = newProject(charImg(), { name });
  setParts(project, [{ name: '눈', shapes: [{ x: 33, y: 35, w: 10, h: 10 }, { x: 53, y: 35, w: 10, h: 10 }], motion: 'blink' }, { name: '몸', shape: { x: 22, y: 60, w: 52, h: 18 }, motion: 'sway' }]);
  const path = join(dir, `${name}.json`); await saveProject(path, project);
  return { path, project: await loadProject(path) };
}

test('AI 작업: 재료 파일, 검사, 채택, 막는 장치', async () => {
  const { path, project } = await freshProject('job');
  const s = await startJob(path, project, { part: '눈', change: 'blink', candidates: 2 });
  for (const f of ['input', 'inputWhite', 'hint', 'mask', 'prompt']) assert.ok(existsSync(s.files[f]), f);
  assert.match(s.instructions, /cand-1\.png/); assert.match(s.job.prompt, /eyes gently closed/);
  const mask = decodePNG(await readFile(s.files.mask));
  assert.equal(mask.data[(40 * W + 38) * 4], 255, '눈 자리는 흰색'); assert.equal(mask.data[(5 * W + 5) * 4], 0, '먼 곳은 검정');
  await assert.rejects(reviewJob(path, project, s.job.id), /후보 그림이 아직 없어요/);
  await mockCandidates(path, project, s.job.id);
  const r = await reviewJob(path, project, s.job.id);
  assert.equal(r.results[0].verdict, 'pass'); assert.equal(r.results[1].verdict, 'fail'); assert.equal(r.best, 1);
  assert.ok(existsSync(r.results[0].compare));
  await assert.rejects(adoptCandidate(path, project, s.job.id, 2), /걸러졌어요/);
  await assert.rejects(adoptCandidate(path, project, s.job.id, 3), /검사하지 않았어요/);
  const ok = await adoptCandidate(path, project, s.job.id, 1);
  assert.equal(ok.frames, 1); assert.equal(project.layers[0].motion, 'none'); assert.equal(project.layers[0].frameMode, 'flash');
  await assert.rejects(adoptCandidate(path, project, s.job.id, 1), /이미 들어가/);
  // 검사 뒤에 파일이 바뀌면 다시 검사해야 해요
  const later = new Date(Date.now() + 5000); await utimes(join(s.dir, 'cand-2.png'), later, later);
  await assert.rejects(adoptCandidate(path, project, s.job.id, 2, { force: true }), /다시 검사/);
  // 부위 모양이 바뀌면 작업은 쓸 수 없어요
  setParts(project, [{ name: '눈', shape: { x: 30, y: 30, w: 40, h: 16 } }]);
  await assert.rejects(reviewJob(path, project, s.job.id), /모양이 바뀌었어요/);
  assert.equal(project.layers[0].frames.length, 0, '모양이 바뀐 부위의 프레임은 지워짐');
  assert.equal((await listJobs(path)).length, 1);
});

test('AI 작업: 흰 배경으로 크게 그린 후보도 제자리에 맞춰 검사', async () => {
  const { path, project } = await freshProject('white');
  const s = await startJob(path, project, { part: '눈', change: '윙크', candidates: 1 });
  assert.equal(s.job.preset, 'custom'); assert.match(s.job.prompt, /윙크/);
  const flat = decodePNG(await readFile(s.files.inputWhite));
  for (let y = 35; y < 45; y++) for (let x = 53; x < 63; x++) flat.data.set([140, 220, 138, 255], (y * W + x) * 4); // 한쪽 눈을 감김
  await writeFile(join(s.dir, 'cand-1.png'), encodePNG(resize(flat, W * 2, H * 2)));
  const r = await reviewJob(path, project, s.job.id);
  assert.equal(r.results[0].whiteBackgroundRemoved, true);
  assert.notEqual(r.results[0].verdict, 'fail', JSON.stringify(r.results[0].issues));
  await adoptCandidate(path, project, s.job.id, 1, { acceptWarnings: true });
  const fr = project.layers[0].frames[0], fw = decodePNG(Buffer.from(fr.png.split(',')[1], 'base64')).width;
  assert.ok(fr.x <= 33 && fr.x + fw >= 63, '프레임은 두 눈 자리를 덮음');
});

test('AI 작업: 몸 채우기를 채택하면 작업 파일에 남고, 부위를 바꾸면 기본으로 돌아감', async () => {
  const { path, project } = await freshProject('fill');
  const s = await startJob(path, project, { kind: 'fill', candidates: 1 });
  assert.deepEqual(s.job.parts, ['눈', '몸']);
  await mockCandidates(path, project, s.job.id);
  await reviewJob(path, project, s.job.id);
  await adoptCandidate(path, project, s.job.id, 1, { acceptWarnings: true });
  assert.equal(summary(project).usesAiBody, true);
  const notes = setParts(project, [{ name: '몸', shape: { x: 22, y: 58, w: 52, h: 20 } }]);
  assert.ok(notes.some((n) => /기본 메우기/.test(n)));
  assert.equal(summary(project).usesAiBody, false);
});

test('AI 작업: 잘못된 요청은 거절', async () => {
  const { path, project } = await freshProject('bad');
  await assert.rejects(startJob(path, project, { part: '꼬리', change: 'blink' }), /부위가 없어요/);
  await assert.rejects(startJob(path, project, { part: '눈' }), /바꿀 모습/);
  await assert.rejects(startJob(path, project, { kind: 'draw' }), /kind/);
  await assert.rejects(reviewJob(path, project, '../../etc'), /작업 번호/);
});

/* ---------- 내보내기 ---------- */

test('내보내기: WebP 장면이 그린 장면과 같고, 시트·SVG·PNG도 만들어짐', async () => {
  const { path, project } = await freshProject('exp');
  const w = await exportAnimation(project, 'webp', join(dir, 'a.webp'), { fps: 12, size: 48 });
  assert.equal(w.frames, 24);
  const chunks = vp8lChunks(await readFile(w.files[0]));
  assert.equal(chunks.length, 24);
  assert.ok(sameVisible(renderSized(project, 5 / 24, { w: 48, h: 48 }), decodeVP8L(chunks[5])));
  const sh = await exportAnimation(project, 'sheet', join(dir, 'a.png'), { fps: 12, size: 48 });
  const meta = JSON.parse(await readFile(sh.files[1], 'utf8'));
  assert.equal(decodePNG(await readFile(sh.files[0])).width, sh.width); assert.ok(JSON.stringify(meta).includes('a.png'));
  const svg = await exportAnimation(project, 'svg', join(dir, 'a.svg'), {});
  const text = await readFile(svg.files[0], 'utf8');
  assert.match(text, /^<svg/); assert.match(text, /@keyframes/); assert.doesNotMatch(text, /<script/i);
  const fr = await exportAnimation(project, 'frames', join(dir, 'frames'), { fps: 12, size: 32, bg: '#ffffff' });
  assert.equal(fr.files.length, 25);
  await assert.rejects(exportAnimation(project, 'gif', join(dir, 'a.gif')), /format/);
  await assert.rejects(exportAnimation(project, 'webp', join(dir, 'b.webp'), { fps: 7 }), /fps/);
  await assert.rejects(exportAnimation(project, 'webp', join(dir, 'b.webp'), { bg: 'red' }), /bg/);
});

/* ---------- 외곽선 맞춤 자르기 ---------- */
import { analyze, snapShape, cutShape, polygonCut } from '../web/js/snap.js';
import { sanitizeLayers, shapesKey } from '../web/js/layers.js';

/** 테스트용 그림: 검은 외곽선 몸(큰 원) + 몸에 붙은 팔(외곽선 있는 막대) + 눈 두 개. */
function snapScene() {
  const W = 200, H = 200, d = new Uint8ClampedArray(W * H * 4);
  const put = (x, y, r, g, b) => { const i = (y * W + x) * 4; d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const db = Math.hypot(x - 110, y - 110);
    if (db <= 60) put(x, y, ...(db > 55 ? [30, 30, 30] : [140, 220, 140])); // 몸
  }
  // 팔: 몸 왼쪽 위로 비스듬히 뻗은 막대, 외곽선 두께 4
  for (let y = 10; y < 100; y++) for (let x = 10; x < 100; x++) {
    const t = Math.max(0, Math.min(1, ((x - 30) * 50 + (y - 30) * 50) / (2 * 50 * 50))), px = 30 + t * 50, py = 30 + t * 50;
    const dd = Math.hypot(x - px, y - py);
    if (dd <= 14) put(x, y, ...(dd > 10 ? [30, 30, 30] : [200, 140, 90]));
  }
  // 눈: 몸 안의 작은 검은 원 두 개(가운데 흰 반짝임)
  for (const [ex, ey] of [[95, 100], [130, 100]]) for (let y = ey - 8; y <= ey + 8; y++) for (let x = ex - 8; x <= ex + 8; x++) {
    const dd = Math.hypot(x - ex, y - ey); if (dd <= 7) put(x, y, ...(dd < 2 ? [255, 255, 255] : [25, 25, 25]));
  }
  return { W, H, d };
}
const inMask = (c, W, x, y) => !!c.mask[y * W + x];

test('외곽선 맞춤: 몸까지 들어간 팔 모양이어도 몸은 자르지 않음', () => {
  const { W, H, d } = snapScene(), A = analyze(d, W, H);
  const poly = [[10, 10], [60, 10], [102, 80], [102, 100], [70, 100], [10, 50]]; // 몸 안쪽까지 넉넉하게
  const c = snapShape(A, poly);
  assert.equal(c.mode, 'snap');
  assert.ok(inMask(c, W, 50, 50), '팔 가운데');
  assert.ok(inMask(c, W, 40, 30) || inMask(c, W, 30, 40), '팔 외곽선');
  assert.ok(!inMask(c, W, 90, 92), '몸 안쪽 색 면은 들어가지 않아요');
  assert.ok(!inMask(c, W, 95, 97), '반쯤 걸친 눈도 들어가지 않아요');
  assert.ok(inMask(c, W, 85, 85), '몸 위에 겹친 팔 끝은 들어가요');
  const old = polygonCut(A, poly, 3);
  assert.ok(old.mask[92 * W + 90], '다각형 그대로였다면 몸이 들어갔을 자리');
});

test('외곽선 맞춤: 눈을 감싼 상자는 눈만 자르고 얼굴은 남김', () => {
  const { W, H, d } = snapScene(), A = analyze(d, W, H);
  const c = snapShape(A, [[84, 89], [106, 89], [106, 111], [84, 111]]);
  assert.ok(inMask(c, W, 95, 100) && inMask(c, W, 100, 100), '눈과 반짝임');
  assert.ok(!inMask(c, W, 86, 91), '눈 둘레의 얼굴');
  assert.ok(c.count > 100 && c.count < 260);
});

test('자르기 방식 polygon은 다각형 그대로, 투명한 곳은 빼고 자름', () => {
  const { W, H, d } = snapScene(), A = analyze(d, W, H);
  const poly = [[84, 89], [106, 89], [106, 111], [84, 111]];
  const p = cutShape(A, { cut: 'polygon' }, poly), s = cutShape(A, {}, poly);
  assert.equal(p.mode, 'polygon'); assert.equal(s.mode, 'snap');
  assert.ok(inMask(p, W, 86, 91), '다각형 그대로면 얼굴도 들어가요');
  const empty = cutShape(A, {}, [[0, 190], [10, 190], [10, 199], [0, 199]]);
  assert.equal(empty.count, 0, '투명한 곳만 덮으면 잘린 픽셀이 없어요');
});

test('자르기 방식은 작업 파일에 남고, 바꾸면 AI 몸 그림 열쇠도 바뀜', () => {
  const [a] = sanitizeLayers([{ name: '팔', shapes: [[[0, 0], [5, 0], [5, 5]]], cut: 'polygon' }]);
  const [b] = sanitizeLayers([{ name: '팔', shapes: [[[0, 0], [5, 0], [5, 5]]], cut: 'weird' }]);
  assert.equal(a.cut, 'polygon'); assert.equal(b.cut, 'snap');
  assert.notEqual(shapesKey([a]), shapesKey([b]));
  const [old] = sanitizeLayers([{ name: '팔', shapes: [[[0, 0], [5, 0], [5, 5]]] }]);
  assert.equal(shapesKey([b]), shapesKey([old]), '예전 파일(자르기 방식 없음)과 열쇠가 같아요');
});
