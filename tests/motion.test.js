import test from 'node:test';
import assert from 'node:assert/strict';
import { I, mul, rotAbout, apply, motionM, MOTIONS, blinkAmount, frameIndexAt, phaseOf } from '../web/js/motion.js';

const close = (a, b, e = 1e-9) => a.every((v, i) => Math.abs(v - b[i]) < e);

test('행렬 곱하기: 단위 행렬은 그대로', () => {
  const m = [2, 0.5, -1, 3, 10, 20];
  assert.ok(close(mul(I(), m), m));
  assert.ok(close(mul(m, I()), m));
});

test('돌림축 회전은 축을 움직이지 않음', () => {
  const m = rotAbout(0.7, 100, 50);
  assert.ok(close(apply(m, [100, 50]), [100, 50], 1e-9));
  assert.notDeepEqual(apply(m, [0, 0]).map(Math.round), [0, 0]);
});

test('모든 움직임은 한 바퀴 뒤 처음과 같음 (반복이 끊기지 않음)', () => {
  for (const [k] of MOTIONS) for (const speed of [1, 2, 3]) {
    const a = motionM(k, 0, 1, speed, 0.3, [50, 60], 1), b = motionM(k, 1, 1, speed, 0.3, [50, 60], 1);
    assert.ok(close(a, b, 1e-6), `${k} speed ${speed}`);
  }
});

test('깜빡이기는 시작점 근처에서만 눈을 감음', () => {
  assert.equal(blinkAmount(0), 1);
  assert.equal(blinkAmount(0.5), 0);
  // 깜빡임은 눈을 납작하게 누르지 않고, 감은 눈 그림(프레임 1)으로 바꿔 보여 줘요
  assert.ok(close(motionM('blink', 0, 1, 1, 0, [0, 100], 0), I()), '눈 조각은 그대로');
  const L = { motion: 'blink', frames: [], speed: 1, phase: 0 };
  assert.equal(frameIndexAt(L, 0), 1, '시작점에서는 감은 눈');
  assert.equal(frameIndexAt(L, 0.5), 0, '가운데서는 뜬 눈');
});

test('모르는 움직임은 멈춤', () => { assert.ok(close(motionM('dance', 0.3, 1, 1, 0, [0, 0]), I())); });

test('phaseOf는 늘 0~1', () => { for (const u of [-1.2, 0, 0.5, 3.7]) { const p = phaseOf(u, 2, 0.9); assert.ok(p >= 0 && p < 1); } });

test('프레임 바꾸기: flash는 잠깐만, cycle은 차례로', () => {
  const png = 'data:image/png;base64,AA==';
  const flash = { frames: [{ png }], frameMode: 'flash', phase: 0, speed: 1 };
  assert.equal(frameIndexAt(flash, 0), 1);
  assert.equal(frameIndexAt(flash, 0.5), 0);
  const cyc = { frames: [{ png }, { png }], frameMode: 'cycle', phase: 0, speed: 1 };
  assert.deepEqual([0, 0.34, 0.67].map((u) => frameIndexAt(cyc, u)), [0, 1, 2]);
  assert.equal(frameIndexAt({ frames: [] }, 0), 0);
});
