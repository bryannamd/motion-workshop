import test from 'node:test';
import assert from 'node:assert/strict';
import { transformCss, visibilityCss, escAttr } from '../web/js/svg.js';
import { sanitizeLayers, sanitizeWhole, parseProject, shapesKey } from '../web/js/layers.js';
import { sheetLayout, sheetMeta, outputSize, frameDurations } from '../web/js/sprites.js';

test('SVG: 움직이지 않으면 keyframes 없이', () => {
  const I = [1, 0, 0, 1, 0, 0];
  assert.equal(transformCss('a', [I, I, I], 2), '#a{transform:matrix(1,0,0,1,0,0)}');
  const css = transformCss('b', [I, [1, 0, 0, 1, 5, 0], I], 2);
  assert.match(css, /@keyframes kb\{0%\{.*50%\{transform:matrix\(1,0,0,1,5,0\)\}100%/);
  assert.match(css, /animation:kb 2s linear infinite/);
  assert.match(visibilityCss('v', [true, false, true], 2), /step-end/);
  assert.equal(visibilityCss('v', [true, true], 2), '#v{opacity:1}');
  assert.equal(escAttr('<a href="x">&\''), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
});

test('부위 정리: 이상한 값은 고치거나 버림', () => {
  const out = sanitizeLayers([
    { name: 'x'.repeat(50), motion: 'hack', amt: 99, speed: 9, phase: -3, z: 'side', pivot: [1e9, -5], shapes: [[[0, 0], [10, 0], [10, 10], ['a', 1]], [[1, 1]]] },
    { shapes: [] }, null, 'str',
    { name: '눈', motion: 'blink', shapes: [[[1, 1], [5, 1], [5, 5]]], frames: [{ png: 'javascript:alert(1)' }, { png: 'data:image/png;base64,AAAA', x: -4, y: 900, name: 'a' }] },
  ], 100, 100);
  assert.equal(out.length, 2);
  assert.equal(out[0].name.length, 30); assert.equal(out[0].motion, 'none'); assert.equal(out[0].amt, 2);
  assert.equal(out[0].speed, 2); assert.equal(out[0].phase, 0); assert.equal(out[0].z, 'front');
  assert.deepEqual(out[0].pivot, [100, 0]); assert.equal(out[0].shapes.length, 1); assert.equal(out[0].shapes[0].length, 3);
  assert.equal(out[1].frames.length, 1); assert.deepEqual([out[1].frames[0].x, out[1].frames[0].y], [0, 100]);
  assert.deepEqual(sanitizeWhole({ motion: 'blink', amt: 'x' }), { motion: 'none', amt: 1, speed: 1 });
});

test('작업 파일 읽기', () => {
  assert.throws(() => parseProject('{'), /JSON/);
  assert.throws(() => parseProject('{"app":"other"}'), /작업 파일/);
  assert.throws(() => parseProject(JSON.stringify({ app: 'motion-workshop', image: 'http://evil/x.png' })), /작업 파일/);
  const d = parseProject(JSON.stringify({ app: 'motion-workshop', image: 'data:image/png;base64,AAAA', loop: 99, layers: [], baseFill: '<svg>' }));
  assert.equal(d.loop, 4); assert.equal(d.baseFill, null);
});

test('부위 모양 열쇠는 모양이 바뀌면 달라짐', () => {
  const a = [{ shapes: [[[0, 0], [1, 0], [1, 1]]] }], b = [{ shapes: [[[0, 0], [1, 0], [1, 2]]] }];
  assert.equal(shapesKey(a), shapesKey(structuredClone(a)));
  assert.notEqual(shapesKey(a), shapesKey(b));
});

test('스프라이트 시트 배치', () => {
  const l = sheetLayout(10, 64, 32);
  assert.equal(l.cols, 4); assert.equal(l.rows, 3); assert.equal(l.width, 256); assert.equal(l.height, 96);
  assert.deepEqual(l.cells[5], { x: 64, y: 32, w: 64, h: 32 });
  assert.equal(sheetLayout(16, 1024, 1024).cols, 4);
  assert.throws(() => sheetLayout(120, 1024, 1024), /너무 커요/, '휴대폰에서 못 여는 큰 시트는 만들지 않음');
  const meta = sheetMeta({ name: '토리', image: 't.png', layout: l, fps: 24, loopSec: 2 });
  assert.equal(meta.frames.length, 10); assert.equal(meta.frames.reduce((a, f) => a + f.duration, 0), 2000); assert.equal(meta.columns, 4);
  assert.deepEqual(outputSize(512, 256, 256), { w: 256, h: 128, k: 0.5 });
  assert.deepEqual(outputSize(512, 256, 0), { w: 512, h: 256, k: 1 });
});

test('장마다 길이: 합이 정확히 맞음', () => {
  const d = frameDurations(48, 2000);
  assert.equal(d.reduce((a, b) => a + b, 0), 2000); assert.ok(d.every((x) => x === 41 || x === 42));
});
