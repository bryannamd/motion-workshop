// 부위를 깔끔하게 떼어 내는지 시험: 안 움직이는 부위, 감은 눈 그림, 몸 뒤 부위 자리 비우기와 덧대기.
import test from 'node:test';
import assert from 'node:assert/strict';
import { newProject, setParts, build, renderFrame } from '../core/project.js';
import { analyze, backSplit } from '../web/js/snap.js';
import { character, fillRect, blank } from './helpers.js';

const W = 96, H = 96;
const isDark = (d, i) => d[i * 4 + 3] > 128 && 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2] < 100;

/** 초록 몸에 짙은 눈 두 개 */
function face() {
  const img = character(W, H);
  fillRect(img, W, 34, 36, 42, 44, [25, 20, 40]);
  fillRect(img, W, 54, 36, 62, 44, [25, 20, 40]);
  return { width: W, height: H, data: img };
}

test('움직이지 않거나 깜빡이기만 하는 부위는 몸 그림에서 떼지 않음', () => {
  const { project } = newProject(face(), { name: '눈' });
  setParts(project, [{ name: '눈', shapes: [{ x: 31, y: 33, w: 14, h: 14 }, { x: 51, y: 33, w: 14, h: 14 }], motion: 'blink' },
    { name: '점', shape: { x: 24, y: 60, w: 10, h: 10 }, motion: 'none' }], { whole: { motion: 'none' } });
  const b = build(project), src = project._img.data;
  assert.equal(b.region.some((v) => v), false, '떼어 낸 자리가 없어요');
  for (const i of [40 * W + 38, 65 * W + 28]) for (let c = 0; c < 4; c++) assert.equal(b.base.data[i * 4 + c], src[i * 4 + c]);
});

test('깜빡임은 감은 눈 그림으로 바뀌고, 뜬 때는 원래 그림 그대로', () => {
  const { project } = newProject(face(), { name: '깜빡' });
  setParts(project, [{ name: '눈', shapes: [{ x: 31, y: 33, w: 14, h: 14 }, { x: 51, y: 33, w: 14, h: 14 }], motion: 'blink', phase: 0 }], { whole: { motion: 'none' } });
  assert.equal(build(project).frames[0].length, 1, '감은 눈 그림 한 장');
  const shut = renderFrame(project, 0), open = renderFrame(project, 0.25); // 빠르기 2: 0과 0.5에 감아요
  const count = (im) => { let n = 0; for (let y = 33; y < 47; y++) for (let x = 31; x < 45; x++) if (isDark(im.data, y * W + x)) n++; return n; };
  assert.ok(count(open) >= 60, '뜬 눈은 짙은 눈동자가 보여요');
  assert.ok(count(shut) < count(open) / 2, '감은 눈은 짙은 곳이 눈꺼풀 선만큼으로 줄어요');
  // 눈동자 자리는 감은 눈 그림이 완전히 덮어요(반투명하면 눈 둘레에 가는 테두리가 비쳐요)
  const lid = build(project).frames[0][0], la = (x, y) => lid.img.data[((y - lid.y) * lid.img.width + (x - lid.x)) * 4 + 3];
  for (const [x, y] of [[34, 36], [41, 36], [34, 43], [41, 43], [54, 36], [61, 43]]) assert.equal(la(x, y), 255, `${x},${y}`);
});

test('몸 뒤 꼬리: 몸 선은 몸에 남고, 꼬리 자리는 비우되 맞닿은 곳은 덧대 둠', () => {
  const img = character(W, H);
  fillRect(img, W, 73, 40, 94, 60, [40, 30, 30]); // 꼬리 외곽선
  fillRect(img, W, 73, 43, 91, 57, [140, 220, 138]); // 꼬리 면(몸과 같은 색, 몸 선 안쪽부터)
  fillRect(img, W, 73, 23, 76, 77, [40, 30, 30]); // 몸 오른쪽 선은 꼬리 위로 이어져요(꼬리가 몸 뒤)
  const { project } = newProject({ width: W, height: H, data: img }, { name: '꼬리' });
  setParts(project, [{ name: '꼬리', shape: { x: 70, y: 37, w: 26, h: 26 }, motion: 'wave', z: 'back', pivot: [76, 50] }], { whole: { motion: 'none' } });
  const b = build(project), a = (x, y) => b.base.data[(y * W + x) * 4 + 3];
  assert.equal(a(74, 50), 255, '몸 선은 몸 그림에 남아요');
  assert.equal(a(92, 50), 0, '꼬리 끝 자리는 비워요');
  assert.equal(a(77, 50), 255, '몸과 맞닿은 꼬리 뿌리는 덧대 남겨요');
  const tail = b.pieces[0], inPiece = (x, y) => tail.img.data[((y - tail.y) * tail.img.width + (x - tail.x)) * 4 + 3] > 0;
  assert.equal(inPiece(74, 50), false, '꼬리 조각은 몸 선을 가져가지 않아요');
  assert.equal(inPiece(85, 50), true);
});

test('몸 뒤 부위가 다른 그림(구름) 위에 걸친 곳은 비우지 않고 메울 곳으로 나눔', () => {
  const img = blank(W, H);
  fillRect(img, W, 10, 10, 40, 40, [240, 240, 235]); // 몸
  fillRect(img, W, 56, 10, 86, 40, [200, 190, 240]); // 구름
  fillRect(img, W, 36, 20, 60, 30, [150, 230, 210]); // 날개(몸 뒤, 구름 앞)
  const A = analyze(img, W, H), mask = new Uint8Array(W * H);
  for (let y = 20; y < 30; y++) for (let x = 36; x < 60; x++) mask[y * W + x] = 1;
  const over = backSplit(A, mask, [36, 20, 60, 30], [37, 25]);
  assert.equal(over[25 * W + 38], 0, '몸 쪽은 비워요');
  assert.equal(over[25 * W + 58], 1, '구름 쪽은 이어 그려 메워요');
  assert.equal(backSplit(A, mask, [36, 20, 60, 30], null).some((v) => v), false, '기준점이 없으면 모두 비워요');
});

test('팔이 몸 선을 가로지르는 곳: 팔 위아래로 이어진 몸 선 토막은 팔 조각에 딸려 가지 않음', () => {
  const img = character(W, H);
  fillRect(img, W, 60, 44, 94, 57, [40, 30, 30]); // 팔 외곽선(몸 안쪽까지 닫혀 있어요)
  fillRect(img, W, 63, 47, 91, 54, [140, 220, 138]); // 팔 면(몸 앞이라 몸 오른쪽 선을 덮어요)
  const { project } = newProject({ width: W, height: H, data: img }, { name: '팔' });
  setParts(project, [{ name: '팔', shape: { x: 58, y: 36, w: 38, h: 28 }, motion: 'wave', pivot: [64, 50] }], { whole: { motion: 'none' } });
  const arm = build(project).pieces[0];
  const inPiece = (x, y) => x >= arm.x && y >= arm.y && x < arm.x + arm.img.width && y < arm.y + arm.img.height
    && arm.img.data[((y - arm.y) * arm.img.width + (x - arm.x)) * 4 + 3] > 0;
  for (const y of [42, 58]) assert.equal(inPiece(75, y), false, `몸 선 토막 75,${y}`);
  assert.equal(inPiece(85, 45), true, '팔 윗선은 팔 것');
  assert.equal(inPiece(85, 50), true);
});
