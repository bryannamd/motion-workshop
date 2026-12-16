import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCandidate, diffImage, mergeJudge, paletteOf } from '../web/js/review.js';
import { fillRect, rectMask, character } from './helpers.js';

const W = 96, H = 96, eyes = rectMask(W, H, 30, 32, 66, 48);
const run = (cand, kind = 'frame', mask = eyes) => analyzeCandidate({ orig: character(), cand, mask, W, H, kind });

test('고른 곳만 알맞게 바뀌면 통과', () => {
  const c = character(); fillRect(c, W, 34, 36, 42, 44, [140, 220, 138]); fillRect(c, W, 34, 39, 42, 41, [40, 30, 30]); // 눈 감음
  const r = run(c);
  assert.equal(r.verdict, 'pass', JSON.stringify(r));
  assert.ok(r.metrics.inside > 0.02);
});

test('프레임인데 아무것도 안 바뀌면 걸러짐', () => {
  const r = run(character());
  assert.equal(r.verdict, 'fail'); assert.ok(r.issues.some((x) => x.key === 'inside'));
  assert.equal(run(character(), 'fill').verdict, 'pass', '채우기는 그대로여도 괜찮음');
});

test('고르지 않은 곳이 바뀌면(다른 캐릭터) 걸러짐', () => {
  const c = character(); fillRect(c, W, 23, 50, 73, 77, [60, 90, 230]);
  const r = run(c); assert.equal(r.verdict, 'fail'); assert.ok(r.issues.some((x) => x.key === 'outside'));
});

test('캐릭터 밖에 덩어리가 생기면 걸러짐', () => {
  const c = character(); fillRect(c, W, 80, 5, 92, 15, [140, 220, 138]);
  const r = run(c); assert.equal(r.verdict, 'fail'); assert.ok(r.issues.some((x) => x.key === 'stray'));
});

test('처음 보는 색이 많으면 걸러짐', () => {
  const c = character(); fillRect(c, W, 30, 32, 66, 48, [20, 60, 250]);
  const r = run(c); assert.ok(r.issues.some((x) => x.key === 'palette' && x.level === 'fail'));
  assert.ok(paletteOf(character(), W, H).length >= 3);
});

test('배경이 남아 있으면 걸러짐', () => {
  const c = fillRect(new Uint8ClampedArray(W * H * 4), W, 0, 0, W, H, [255, 255, 255]); c.set(character().map((v, i) => (character()[i - (i % 4) + 3] ? v : c[i])));
  const r = run(c); assert.ok(r.issues.some((x) => x.key === 'background' && x.level === 'fail'));
});

test('차이 그림과 AI 검토 합치기', () => {
  const d = diffImage(character(), character(), eyes, W, H); assert.equal(d.length, W * H * 4);
  const base = { verdict: 'pass', score: 100, issues: [], metrics: {} };
  assert.equal(mergeJudge(base, { available: false }).verdict, 'pass');
  const m = mergeJudge(base, { available: true, verdict: 'pass', same_character: false, score: 30, reason_ko: '다른 캐릭터' });
  assert.equal(m.verdict, 'fail'); assert.equal(m.score, 65); assert.match(m.issues[0].msg, /다른 캐릭터/);
  assert.equal(mergeJudge(base, { available: true, verdict: 'warn', score: 80 }).verdict, 'warn');
});

test('고른 곳을 지워 버린 후보는 걸러짐 (눈을 감은 게 아니라 없앰)', () => {
  const c = character(); fillRect(c, W, 20, 20, 76, 80, [0, 0, 0, 0]);
  const eraseEyes = character(); for (let y = 30; y < 48; y++) for (let x = 30; x < 66; x++) eraseEyes[(y * W + x) * 4 + 3] = 0;
  const r = run(eraseEyes); assert.equal(r.verdict, 'fail'); assert.ok(r.issues.some((x) => x.key === 'coverage'));
  assert.equal(run(eraseEyes, 'fill').verdict, 'fail', '메우기 자리에 구멍이 나도 걸러짐');
});

test('원래부터 그림 테두리에 닿은 캐릭터는 배경 검사에서 억울하게 걸러지지 않음', () => {
  const orig = fillRect(new Uint8ClampedArray(W * H * 4), W, 0, 30, W, H, [140, 220, 138]); // 아래쪽이 잘린 상반신
  const cand = new Uint8ClampedArray(orig); fillRect(cand, W, 40, 40, 48, 44, [40, 30, 30]);
  const r = analyzeCandidate({ orig, cand, mask: rectMask(W, H, 36, 36, 52, 48), W, H, kind: 'frame' });
  assert.equal(r.metrics.background, 0); assert.notEqual(r.verdict, 'fail');
});
