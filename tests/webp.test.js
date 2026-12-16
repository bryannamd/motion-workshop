import test from 'node:test';
import assert from 'node:assert/strict';
import { chunk, concat, riffChunks, frameChunks, muxAnimatedWebp } from '../web/js/webp.js';

function fakeStill(payload) {
  const vp8l = chunk('VP8L', payload), body = concat([new TextEncoder().encode('WEBP'), vp8l]);
  const out = new Uint8Array(8 + body.length), v = new DataView(out.buffer);
  out.set(new TextEncoder().encode('RIFF')); v.setUint32(4, body.length, true); out.set(body, 8);
  return out;
}

test('조각은 홀수 길이면 한 바이트를 덧댐', () => {
  assert.equal(chunk('TEST', new Uint8Array(3)).length, 12);
  assert.equal(chunk('TEST', new Uint8Array(4)).length, 12);
});

test('여러 장을 움직이는 WebP로 엮기', () => {
  const frames = [fakeStill(new Uint8Array([1, 2, 3])), fakeStill(new Uint8Array([4, 5, 6, 7]))].map(frameChunks);
  const out = muxAnimatedWebp(frames, { width: 300, height: 200, durationMs: 41.6 });
  const v = new DataView(out.buffer);
  assert.equal(v.getUint32(4, true), out.length - 8, 'RIFF 길이');
  const ch = riffChunks(out);
  assert.deepEqual(ch.map((c) => c.id), ['VP8X', 'ANIM', 'ANMF', 'ANMF']);
  const x = ch[0].data;
  assert.equal(x[0] & 0x12, 0x12, '애니메이션 + 투명');
  assert.equal(x[4] | (x[5] << 8) | (x[6] << 16), 299);
  assert.equal(x[7] | (x[8] << 8) | (x[9] << 16), 199);
  const f = ch[2].data;
  assert.equal(f[12] | (f[13] << 8) | (f[14] << 16), 42, '한 장면 길이(ms)');
  assert.equal(String.fromCharCode(...f.subarray(16, 20)), 'VP8L');
});

test('잘못된 입력은 거절', () => {
  assert.throws(() => riffChunks(new Uint8Array(20)));
  assert.throws(() => muxAnimatedWebp([], { width: 1, height: 1, durationMs: 10 }));
  assert.throws(() => muxAnimatedWebp([[]], { width: 0, height: 1, durationMs: 10 }));
});

test('장마다 다른 길이도 넣을 수 있음', () => {
  const f = frameChunks(fakeStill(new Uint8Array([1, 2])));
  const ch = riffChunks(muxAnimatedWebp([f, f], { width: 2, height: 2, durationMs: [41, 42] }));
  const d = (c) => c.data[12] | (c.data[13] << 8) | (c.data[14] << 16);
  assert.deepEqual([d(ch[2]), d(ch[3])], [41, 42]);
});
