import test from 'node:test';
import assert from 'node:assert/strict';
import { chamfer, polygonMask, fillHiddenRGBA, compositeMasked, cutMasked, maskBBox, removeWhiteBackground, dilate } from '../web/js/fill.js';
import { blank, fillRect, rectMask, px, character } from './helpers.js';

test('거리 변환', () => {
  const W = 5, H = 1, src = new Uint8Array([1, 0, 0, 0, 0]);
  assert.deepEqual(Array.from(chamfer(src, W, H)), [0, 1, 2, 3, 4]);
});

test('다각형 마스크는 넓이가 맞음', () => {
  const m = polygonMask([[[10, 10], [30, 10], [30, 20], [10, 20]]], 40, 40);
  assert.equal(m.reduce((a, b) => a + b, 0), 200);
  assert.deepEqual(maskBBox(m, 40, 40), [10, 10, 30, 20]);
  const g = polygonMask([[[10, 10], [30, 10], [30, 20], [10, 20]]], 40, 40, 2);
  assert.ok(g.reduce((a, b) => a + b, 0) > 200);
  assert.equal(polygonMask([[[1, 1], [2, 2]]], 10, 10).reduce((a, b) => a + b, 0), 0, '점이 셋보다 적으면 비어 있음');
});

test('빈자리 메우기: 몸 안은 몸 색, 몸 밖은 투명', () => {
  const W = 60, H = 40, img = fillRect(blank(W, H), W, 0, 0, 40, 40, [100, 200, 100]);
  fillRect(img, W, 15, 10, 25, 30, [255, 0, 0]); // 몸 안의 부위(빨강)
  fillRect(img, W, 40, 15, 55, 25, [255, 0, 0]); // 몸 밖으로 튀어나온 부위
  const region = new Uint8Array(W * H);
  for (let y = 8; y < 32; y++) for (let x = 13; x < 27; x++) region[y * W + x] = 1;
  for (let y = 13; y < 27; y++) for (let x = 40; x < 57; x++) region[y * W + x] = 1;
  const out = fillHiddenRGBA(img, region, W, H);
  const [r, g, , a] = px(out, W, 20, 20);
  assert.ok(g > 180 && r < 130 && a === 255, `몸 색이어야 함: ${r},${g}`);
  assert.equal(px(out, W, 52, 20)[3], 0, '몸 밖은 투명');
  assert.deepEqual(px(out, W, 5, 5), px(img, W, 5, 5), '메울 곳 밖은 그대로');
});

test('마스크 합치기: 마스크 밖은 원래 그대로', () => {
  const W = 20, H = 20, a = fillRect(blank(W, H), W, 0, 0, 20, 20, [10, 20, 30]), b = fillRect(blank(W, H), W, 0, 0, 20, 20, [200, 100, 50]);
  const m = rectMask(W, H, 5, 5, 15, 15), out = compositeMasked(a, b, m, W, H, 2);
  assert.deepEqual(px(out, W, 1, 1), [10, 20, 30, 255]);
  assert.deepEqual(px(out, W, 10, 10), [200, 100, 50, 255]);
  const edge = px(out, W, 5, 10);
  assert.ok(edge[0] > 10 && edge[0] < 200, '경계는 부드럽게');
  const cut = cutMasked(b, m, W, H, 0);
  assert.equal(px(cut, W, 1, 1)[3], 0); assert.equal(px(cut, W, 10, 10)[3], 255);
});

test('흰 배경 지우기: 가장자리와 이어진 흰색만', () => {
  const W = 30, H = 30, img = fillRect(blank(W, H), W, 0, 0, 30, 30, [255, 255, 255]);
  fillRect(img, W, 8, 8, 22, 22, [20, 20, 20]);
  fillRect(img, W, 13, 13, 17, 17, [255, 255, 255]); // 안쪽 흰색(눈 하이라이트)
  const n = removeWhiteBackground(img, W, H);
  assert.equal(n, 900 - 196);
  assert.equal(px(img, W, 0, 0)[3], 0);
  assert.equal(px(img, W, 15, 15)[3], 255, '안쪽 흰색은 남음');
  assert.equal(removeWhiteBackground(character(), 96, 96, { onlyIfOpaque: true }), 0, '이미 투명한 그림은 건드리지 않음');
});

test('넓히기', () => {
  const m = rectMask(10, 10, 4, 4, 5, 5), d = dilate(m, 10, 10, 1);
  assert.equal(d.reduce((a, b) => a + b, 0), 5);
});
