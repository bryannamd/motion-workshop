// 움직임 공방 화면. 그림 고르기, 부위 편집, AI 도우미, 내보내기를 이어 줍니다.
import { MOTIONS, WHOLE_MOTIONS, MOTION_NAMES, motionM, perPiece, mul, frameIndexAt } from './motion.js';
import { polygonMask, dilate, compositeMasked, cutMasked, maskBBox, removeWhiteBackground } from './fill.js';
import { frameChunks, muxAnimatedWebp } from './webp.js';
import { transformCss, visibilityCss, escAttr } from './svg.js';
import { sanitizeLayers, sanitizeWhole, parseProject, shapesKey, staticLayer } from './layers.js';
import { analyze, cutShape, fillHiddenSnap, closedEyes, behindClear, backSplit } from './snap.js';
import { redrawPiece } from './redraw.js';
import { analyzeCandidate, diffImage, mergeJudge } from './review.js';
import { sheetLayout, sheetMeta, outputSize, frameDurations } from './sprites.js';
import { canvas, loadImg, padToSquare, unpad, maskCanvas, hintCanvas, getProviders, generate, judge } from './ai.js';

const $ = (id) => document.getElementById(id);
const esc = escAttr;
const COLORS = ['#f0842a', '#2a8cf0', '#2fae6a', '#c03fd0', '#e0b000', '#e0405a', '#20b0b0'];
const FILL_PAD = 4;
// 새 프레임에서 바꿔도 되는 범위: 부위 둘레에서 몇 픽셀까지. 팔을 드는 것처럼 크게 움직이면 넉넉하게.
const FRAME_PAD = { blink: 6, mouth: 10, armUp: 64, custom: 24 };
const S = {
  name: '', W: 512, H: 512, src: null, whole: { motion: 'breathe', amt: 1, speed: 1 }, layers: [], loop: 2, sel: -1,
  playing: true, edit: false, draw: null, built: null, wholePivot: [256, 480], t0: performance.now(), uFrozen: 0,
  baseFill: null, // { canvas, png, key }: AI로 메운 몸 그림. key가 지금 부위 모양과 같을 때만 씁니다.
  frameImgs: new Map(), // png 데이터 → 불러온 그림
  ai: { info: null, busy: false, job: null, cands: [], compare: -1, auto: 0, ctrl: null },
};
let PRESETS = {};

/* ---------- 그림 도우미 ---------- */
function rgbaOf(c) { return c.getContext('2d').getImageData(0, 0, c.width, c.height).data; }
function toCanvasRGBA(data, W, H) { const c = canvas(W, H); c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data), W, H), 0, 0); return c; }
function alphaBBox(c) {
  const { width: W, height: H } = c, d = rgbaOf(c);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1];
}
function polyPath(ctx, pts) { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); }
const toBlob = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));

/* ---------- 부위 자르기와 빈자리 메우기 ---------- */
// 그림의 선·색 면 분석은 그림이 바뀔 때만 다시 해요.
let snapCache = { src: null, A: null };
function snapAnalysis() {
  if (snapCache.src !== S.src) snapCache = { src: S.src, A: analyze(rgbaOf(S.src), S.W, S.H) };
  return snapCache.A;
}
/** 부위 모양 하나를 자른 결과 { mask, box, count, mode } */
function cutOf(L, sh) { return cutShape(snapAnalysis(), L, sh); }

function build() {
  const { W, H, src } = S; if (!src) return;
  const sdata = rgbaOf(src), A = snapAnalysis();
  // region: 앞 부위가 떠난 자리(이어 그려 메움), behind: 몸 뒤 부위 자리(비움). 움직이지 않는 부위는 몸 그림에 그대로 둬요.
  const region = new Uint8Array(W * H), behind = new Uint8Array(W * H), pieces = [], cuts = [];
  let any = 0, anyBehind = 0;
  // AI가 통째로 다시 그린 레이어 그림(부위 모양이 그릴 때와 같을 때만)
  const sprites = S.layers.map((L) => (L.sprite && L.sprite.key === shapesKey([{ ...L, redraw: false }]) && S.frameImgs.get(L.sprite.png)) || null);
  S.layers.forEach((L, li) => L.shapes.forEach((sh, si) => {
    if (sh.length < 3) return;
    const cut = cutShape(A, L, sh), [x0, y0, x1, y1] = cut.box;
    cuts.push({ li, si, ...cut });
    if (!cut.count || x1 <= x0 || y1 <= y0) return;
    const still = staticLayer(L), over = L.z === 'back' && !still ? backSplit(A, cut.mask, cut.box, L.pivot) : null;
    // 검사 반복이 고른 자동 다듬기(redraw)가 있으면 잘라 낸 픽셀 대신 다듬은 조각을 써요
    const re = !still && L.redraw ? redrawPiece(sdata, A, cut.mask, cut.box, L.redraw) : null;
    const px = re ? re.x : x0, py = re ? re.y : y0, w = re ? re.img.width : x1 - x0, h = re ? re.img.height : y1 - y0;
    const c = canvas(w, h), cx = c.getContext('2d'), im = cx.createImageData(w, h);
    if (re) im.data.set(re.img.data);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const gi = (py + y) * W + (px + x); if (!cut.mask[gi]) continue;
      if (!still && !(re && !re.shape[gi])) {
        if (L.z === 'back' && !over[gi]) { behind[gi] = 1; anyBehind = 1; } else { region[gi] = 1; any = 1; }
      }
      if (!re) { const o = (y * w + x) * 4; for (let k = 0; k < 4; k++) im.data[o + k] = sdata[gi * 4 + k]; }
    }
    cx.putImageData(im, 0, 0);
    const xs = sh.map((p) => p[0]), ys = sh.map((p) => p[1]);
    if (!still && sprites[li]) return; // AI가 통째로 다시 그린 레이어 그림이 있으면 그것 하나를 써요(아래)
    pieces.push({ li, si, c, x: px, y: py, w, h, cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2 });
  }));
  sprites.forEach((img, li) => {
    if (!img || staticLayer(S.layers[li])) return;
    const L = S.layers[li], pts = L.shapes.flat(), xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    pieces.push({ li, si: 0, c: img, x: L.sprite.x, y: L.sprite.y, w: img.width, h: img.height, cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2 });
  });
  const key = shapesKey(S.layers);
  let base, aiBase = false;
  const fullBase = !!S.baseFill && S.baseFill.key === `full:${key}`; // 부르는 AI가 몸 레이어를 통째로 그린 것: 몸 뒤 부위 자리도 그대로 써요
  if (S.baseFill && (S.baseFill.key === key || fullBase)) { base = S.baseFill.canvas; aiBase = true; }
  else { base = any ? toCanvasRGBA(fillHiddenSnap(sdata, region, W, H, A, behind), W, H) : toCanvasRGBA(sdata, W, H); }
  if (anyBehind && !fullBase) { // 몸 뒤 부위 자리를 비워요(맞닿은 곳은 조금 남겨 덧대요). AI 그림이면 복사본에 해요.
    const bd = rgbaOf(base), clear = behindClear(sdata, region, behind, W, H, A, bd), out = new Uint8ClampedArray(bd);
    for (let i = 0; i < clear.length; i++) if (clear[i]) out[i * 4 + 3] = 0;
    base = toCanvasRGBA(out, W, H);
  }
  // AI로 만든 프레임 그림. 프레임이 없는 눈 깜빡임은 감은 눈 그림을 만들어 프레임 1로 써요.
  const frames = S.layers.map((L, li) => {
    if (L.motion === 'blink' && !(L.frames || []).length) {
      const lid = closedEyes(sdata, cuts.filter((c) => c.li === li && c.count).map((c) => c.mask), W, H, A);
      return lid ? [{ img: toCanvasRGBA(lid.img.data, lid.img.width, lid.img.height), x: lid.x, y: lid.y, w: lid.img.width, h: lid.img.height, cx: lid.x + lid.img.width / 2, cy: lid.y + lid.img.height / 2 }] : [];
    }
    return (L.frames || []).map((f) => {
      const img = S.frameImgs.get(f.png); if (!img) return null;
      return { img, x: f.x, y: f.y, w: img.width, h: img.height, cx: f.x + img.width / 2, cy: f.y + img.height / 2 };
    });
  });
  S.built = { base, pieces, region, behind, cuts, key, aiBase, frames };
  document.querySelectorAll('#layers .layer').forEach((el) => { const n = el.querySelector('.note'); if (n) n.textContent = cutNote(+el.dataset.i); });
  updateAiPanel();
}
let buildTimer = 0;
function rebuildSoon() { clearTimeout(buildTimer); buildTimer = setTimeout(() => { build(); draw(); }, 60); }

async function prepFrames() {
  const need = new Set(S.layers.flatMap((L) => (L.frames || []).map((f) => f.png).concat(L.sprite ? [L.sprite.png] : [])));
  for (const k of [...S.frameImgs.keys()]) if (!need.has(k)) S.frameImgs.delete(k);
  await Promise.all([...need].filter((p) => !S.frameImgs.has(p)).map(async (p) => {
    try { S.frameImgs.set(p, await loadImg(p)); } catch { /* 망가진 프레임은 건너뜁니다 */ }
  }));
}

/* ---------- 한 장면 그리기 (미리보기와 내보내기가 함께 씀) ---------- */
function wholeM(u) { const w = S.whole; return motionM(w.motion, u, w.amt, w.speed || 1, 0, S.wholePivot, 0); }
function pieceM(L, u, center, idx) { return motionM(L.motion, u, L.amt, L.speed, L.phase, perPiece(L.motion) ? center : L.pivot, idx); }

/** 각 레이어 요소(조각 또는 프레임)의 그림, 위치, 변환을 시점 u에 맞춰 돌려줍니다. */
function drawList(u) {
  const out = { back: [], front: [] }, wm = wholeM(u), B = S.built;
  S.layers.forEach((L, li) => {
    const fi = frameIndexAt(L, u), z = L.z === 'back' ? 'back' : 'front';
    const fr = fi > 0 && B.frames[li] && B.frames[li][fi - 1];
    if (fr) { out[z].push({ img: fr.img, x: fr.x, y: fr.y, m: mul(wm, pieceM(L, u, [fr.cx, fr.cy], 0)) }); return; }
    B.pieces.forEach((p) => { if (p.li === li) out[z].push({ img: p.c, x: p.x, y: p.y, m: mul(wm, pieceM(L, u, [p.cx, p.cy], p.si)) }); });
  });
  return { ...out, wm };
}

function render(ctx, u, bg, k = 1) {
  const { W, H } = S; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (bg && bg !== 'none') { ctx.fillStyle = bg; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height); }
  if (!S.built) return;
  const K = [k, 0, 0, k, 0, 0], set = (m) => { const t = mul(K, m); ctx.setTransform(t[0], t[1], t[2], t[3], t[4], t[5]); };
  const L = drawList(u);
  ctx.imageSmoothingQuality = 'high';
  for (const e of L.back) { set(e.m); ctx.drawImage(e.img, e.x, e.y); }
  set(L.wm); ctx.drawImage(S.built.base, 0, 0, W, H);
  for (const e of L.front) { set(e.m); ctx.drawImage(e.img, e.x, e.y); }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/* ---------- 무대 ---------- */
const stage = $('stage'), sx = stage.getContext('2d');
function curU() { return S.playing ? ((performance.now() - S.t0) / 1000 / S.loop) % 1 : S.uFrozen; }
function viewScale() { const w = stage.getBoundingClientRect().width; return w > 0 ? S.W / w : 1; }
function draw() {
  if (stage.width !== S.W || stage.height !== S.H) { stage.width = S.W; stage.height = S.H; stage.style.aspectRatio = `${S.W}/${S.H}`; }
  const showEdit = S.edit || S.draw;
  render(sx, showEdit ? 0 : curU(), 'none');
  if (!S.built && S.src) sx.drawImage(S.src, 0, 0);
  if (showEdit) overlay();
}
/** 부위(레이어)마다 잘린 픽셀을 한 색으로 칠한 그림. build가 다시 돌 때까지 재사용해요. */
function cutTint(li, col) {
  const B = S.built; if (!B || !B.cuts) return null;
  B.tints = B.tints || [];
  if (B.tints[li] !== undefined) return B.tints[li];
  const cs = B.cuts.filter((c) => c.li === li && c.count);
  if (!cs.length) return (B.tints[li] = null);
  const x0 = Math.min(...cs.map((c) => c.box[0])), y0 = Math.min(...cs.map((c) => c.box[1]));
  const x1 = Math.max(...cs.map((c) => c.box[2])), y1 = Math.max(...cs.map((c) => c.box[3]));
  const w = x1 - x0, h = y1 - y0, c = canvas(w, h), cx = c.getContext('2d'), im = cx.createImageData(w, h);
  const rgb = [1, 3, 5].map((o) => parseInt(col.slice(o, o + 2), 16)), W = S.W;
  for (const cut of cs) for (let y = cut.box[1]; y < cut.box[3]; y++) for (let x = cut.box[0]; x < cut.box[2]; x++) {
    const gi = y * W + x; if (!cut.mask[gi]) continue;
    const edge = !cut.mask[gi - 1] || !cut.mask[gi + 1] || !cut.mask[gi - W] || !cut.mask[gi + W];
    const o = ((y - y0) * w + (x - x0)) * 4;
    im.data[o] = rgb[0]; im.data[o + 1] = rgb[1]; im.data[o + 2] = rgb[2]; im.data[o + 3] = edge ? 255 : 150;
  }
  cx.putImageData(im, 0, 0);
  return (B.tints[li] = { c, x: x0, y: y0 });
}
function overlay() {
  const k = viewScale(); sx.lineJoin = 'round';
  S.layers.forEach((L, li) => {
    const col = COLORS[li % COLORS.length], sel = li === S.sel;
    // 실제로 잘려 움직이는 픽셀을 색으로 칠하고, 사람이 그린 다각형은 점선으로 보여 줘요.
    const tint = cutTint(li, col);
    if (tint) { sx.globalAlpha = sel ? 0.55 : 0.32; sx.drawImage(tint.c, tint.x, tint.y); sx.globalAlpha = 1; }
    L.shapes.forEach((sh) => {
      polyPath(sx, sh); sx.setLineDash([6 * k, 4 * k]); sx.strokeStyle = col; sx.lineWidth = (sel ? 2 : 1.2) * k; sx.stroke(); sx.setLineDash([]);
      const r = (sh.length > 24 ? 3 : sh.length > 12 ? 4 : 5) * k; // 점이 많으면 손잡이를 작게
      if (sel) sh.forEach((p) => { sx.beginPath(); sx.arc(p[0], p[1], r, 0, 7); sx.fillStyle = '#fff'; sx.fill(); sx.lineWidth = 1.5 * k; sx.stroke(); });
    });
    if (sel && !perPiece(L.motion)) {
      const [x, y] = L.pivot;
      sx.beginPath(); sx.arc(x, y, 9 * k, 0, 7); sx.fillStyle = col; sx.fill(); sx.lineWidth = 3 * k; sx.strokeStyle = '#fff'; sx.stroke();
      sx.beginPath(); sx.moveTo(x - 14 * k, y); sx.lineTo(x + 14 * k, y); sx.moveTo(x, y - 14 * k); sx.lineTo(x, y + 14 * k); sx.strokeStyle = col; sx.lineWidth = 2 * k; sx.stroke();
    }
  });
  if (S.draw) {
    const pts = S.draw.pts; sx.strokeStyle = '#f0842a'; sx.lineWidth = 2.5 * k; sx.beginPath();
    pts.forEach((p, i) => (i ? sx.lineTo(p[0], p[1]) : sx.moveTo(p[0], p[1])));
    if (S.draw.hover && pts.length) sx.lineTo(S.draw.hover[0], S.draw.hover[1]);
    sx.stroke();
    pts.forEach((p, i) => { sx.beginPath(); sx.arc(p[0], p[1], (i ? 4 : 7) * k, 0, 7); sx.fillStyle = i ? '#fff' : '#f0842a'; sx.fill(); sx.strokeStyle = '#f0842a'; sx.stroke(); });
  }
}
function loop() { draw(); requestAnimationFrame(loop); }

const clampPt = (p) => [Math.round(Math.max(0, Math.min(S.W, p[0]))), Math.round(Math.max(0, Math.min(S.H, p[1])))];
function toImg(e) { const r = stage.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * S.W, (e.clientY - r.top) / r.height * S.H]; }
let drag = null;
stage.addEventListener('pointerdown', (e) => {
  const p = toImg(e), k = viewScale();
  if (S.draw) {
    const pts = S.draw.pts;
    if (pts.length >= 3 && Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) < 12 * k) { finishDraw(); return; }
    pts.push(clampPt(p)); updDrawMsg(); return;
  }
  if (!S.edit || S.sel < 0) return;
  const L = S.layers[S.sel];
  if (!perPiece(L.motion) && Math.hypot(p[0] - L.pivot[0], p[1] - L.pivot[1]) < 14 * k) { drag = { t: 'pv' }; stage.setPointerCapture(e.pointerId); return; }
  for (let si = 0; si < L.shapes.length; si++) for (let pi = 0; pi < L.shapes[si].length; pi++) {
    const q = L.shapes[si][pi];
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 10 * k) { drag = { t: 'pt', si, pi }; stage.setPointerCapture(e.pointerId); return; }
  }
  const hit = S.layers.findIndex((L2) => L2.shapes.some((sh) => { polyPath(sx, sh); return sx.isPointInPath(p[0], p[1]); }));
  if (hit >= 0 && hit !== S.sel) { S.sel = hit; renderLayers(); }
});
stage.addEventListener('pointermove', (e) => {
  const p = toImg(e);
  if (S.draw) { S.draw.hover = p; return; }
  if (!drag) return;
  const L = S.layers[S.sel], q = clampPt(p);
  if (drag.t === 'pv') { L.pivot = q; if (L.z === 'back') drag.moved = 1; } // 몸 뒤 부위는 기준점이 몸 그림 나누기를 바꿔요
  else { L.shapes[drag.si][drag.pi] = q; drag.moved = 1; }
});
const endDrag = () => { if (drag && drag.moved) rebuildSoon(); drag = null; };
stage.addEventListener('pointerup', endDrag);
stage.addEventListener('pointercancel', endDrag);

/* ---------- 새 부위 그리기 ---------- */
function startDraw(mode) {
  S.draw = { pts: [], mode }; S.edit = true; syncEdit(); $('drawbar').classList.add('on'); updDrawMsg();
  const r = stage.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) stage.scrollIntoView({ block: 'center' });
}
function updDrawMsg() {
  const n = S.draw ? S.draw.pts.length : 0;
  $('drawmsg').textContent = n < 3 ? `그림 위를 눌러 부위 둘레에 점을 찍어 주세요 (${n}개).` : `점 ${n}개. 첫 점을 다시 누르거나 완료를 누르면 끝나요.`;
  $('drawDone').disabled = n < 3; $('drawUndo').disabled = !n;
}
function finishDraw() {
  const d = S.draw; if (!d || d.pts.length < 3) return;
  if (d.mode === 'add' && S.sel >= 0) S.layers[S.sel].shapes.push(d.pts);
  else {
    const xs = d.pts.map((p) => p[0]), ys = d.pts.map((p) => p[1]);
    S.layers.push({ name: `새 부위 ${S.layers.length + 1}`, motion: 'wave', amt: 1, speed: 2, phase: 0, z: 'front', frames: [], frameMode: 'flash', frameSpeed: 1,
      pivot: [Math.round(xs.reduce((a, b) => a + b) / xs.length), Math.round(Math.max(...ys))], shapes: [d.pts] });
    S.sel = S.layers.length - 1;
  }
  endDraw(); renderLayers(); build();
  setStatus('부위를 만들었어요. 동그라미(돌림축)를 관절 자리로 옮겨 주세요.');
}
function endDraw() { S.draw = null; $('drawbar').classList.remove('on'); }
$('drawDone').onclick = finishDraw;
$('drawUndo').onclick = () => { if (S.draw) { S.draw.pts.pop(); updDrawMsg(); } };
$('drawCancel').onclick = () => endDraw();
document.addEventListener('keydown', (e) => {
  if (!S.draw || e.target.closest('input,select,textarea')) return;
  if (e.key === 'Escape') endDraw(); if (e.key === 'Enter') finishDraw();
});
$('addLayer').onclick = () => startDraw('new');

/* ---------- 움직임 패널 ---------- */
const opt = (list, cur) => list.map((k) => `<option value="${k}"${k === cur ? ' selected' : ''}>${MOTION_NAMES[k]}</option>`).join('');
$('wMotion').innerHTML = opt(WHOLE_MOTIONS, 'breathe');
$('wMotion').onchange = (e) => { S.whole.motion = e.target.value; };
$('wAmt').oninput = (e) => { S.whole.amt = +e.target.value; };

/** 부위마다 몇 픽셀이 잘렸는지 짧게 알려 줘요. 0이면 모양을 다시 봐야 해요. */
function cutNote(li) {
  const B = S.built; if (!B || !B.cuts) return '';
  const n = B.cuts.filter((c) => c.li === li).reduce((a, c) => a + c.count, 0);
  return n ? `${n.toLocaleString()}픽셀을 잘라요` : '잘린 곳이 없어요. 모양을 그림 위로 옮겨 주세요';
}
function renderLayers() {
  $('wMotion').value = S.whole.motion; $('wAmt').value = S.whole.amt;
  const box = $('layers');
  if (!S.layers.length) { box.innerHTML = '<p class="empty">아직 나눈 부위가 없어요. 아래 단추로 움직일 부위를 그려 주세요.</p>'; updateAiPanel(); return; }
  box.innerHTML = S.layers.map((L, i) => `<div class="layer${i === S.sel ? ' sel' : ''}" data-i="${i}">
   <div class="top"><span class="dot" style="background:${COLORS[i % COLORS.length]}"></span>
    <input type="text" data-k="name" value="${esc(L.name)}" aria-label="부위 이름" maxlength="30">
    <button class="small" data-a="sel">${i === S.sel ? '고름' : '고르기'}</button></div>
   <div class="grid2">
    <div><label>움직임</label><select data-k="motion">${opt(MOTIONS.map((m) => m[0]), L.motion)}</select></div>
    <div><label>세기 ${L.amt.toFixed(1)}</label><input type="range" min="0" max="2" step="0.1" data-k="amt" value="${L.amt}"></div>
    <div><label>빠르기</label><select data-k="speed">${[1, 2, 3, 4].map((v) => `<option value="${v}"${v === L.speed ? ' selected' : ''}>한 바퀴에 ${v}번</option>`).join('')}</select></div>
    <div><label>시작 시점</label><input type="range" min="0" max="1" step="0.05" data-k="phase" value="${L.phase}"></div>
   </div>
   ${L.frames && L.frames.length ? `<div class="frames"><label>AI 프레임</label>
     <select data-k="frameMode"><option value="flash"${L.frameMode === 'flash' ? ' selected' : ''}>가끔 한 번 (깜빡이기)</option><option value="cycle"${L.frameMode === 'cycle' ? ' selected' : ''}>차례로 돌아가며</option></select>
     <div class="chips">${L.frames.map((f, k) => `<span class="chip"><img src="${S.frameImgs.has(f.png) ? f.png : ''}" alt="">${esc(f.name)}<button class="x" data-a="delFrame" data-f="${k}" aria-label="${esc(f.name)} 지우기">×</button></span>`).join('')}</div></div>` : ''}
   <div class="grid2">
    <div><label>자르기</label><select data-k="cut"><option value="snap"${L.cut !== 'polygon' ? ' selected' : ''}>외곽선 맞춤</option><option value="polygon"${L.cut === 'polygon' ? ' selected' : ''}>다각형 그대로</option></select></div>
    <div class="note">${cutNote(i)}</div>
   </div>
   <div class="acts">
    <button class="small" data-a="z">${L.z === 'back' ? '몸 뒤에 둠' : '몸 앞에 둠'}</button>
    <button class="small" data-a="add">모양 더하기</button>
    <button class="small" data-a="up" ${i ? '' : 'disabled'}>위로</button>
    <button class="small" data-a="del">지우기</button>
   </div></div>`).join('');
  updateAiPanel();
}
$('layers').addEventListener('input', (e) => {
  const el = e.target, box = el.closest('.layer'); if (!box) return;
  const L = S.layers[+box.dataset.i], k = el.dataset.k;
  if (k === 'name') L.name = el.value.slice(0, 30);
  else if (k === 'amt') { L.amt = +el.value; el.previousElementSibling.textContent = `세기 ${L.amt.toFixed(1)}`; }
  else if (k === 'phase') L.phase = +el.value;
});
$('layers').addEventListener('change', (e) => {
  const el = e.target, box = el.closest('.layer'); if (!box) return;
  const L = S.layers[+box.dataset.i], k = el.dataset.k;
  if (k === 'motion') {
    const was = staticLayer(L); L.motion = el.value; if (perPiece(el.value)) L.speed = Math.min(L.speed, 2);
    if (was !== staticLayer(L) || el.value === 'blink') build(); // 움직임 여부가 바뀌면 몸 그림을 다시 만들어요
  }
  else if (k === 'speed') L.speed = +el.value;
  else if (k === 'frameMode') L.frameMode = el.value === 'cycle' ? 'cycle' : 'flash';
  else if (k === 'cut') { L.cut = el.value === 'polygon' ? 'polygon' : 'snap'; build(); renderLayers(); }
});
$('layers').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const i = +b.closest('.layer').dataset.i, L = S.layers[i], a = b.dataset.a;
  if (a === 'sel') { S.sel = i; S.edit = true; syncEdit(); }
  else if (a === 'z') { L.z = L.z === 'back' ? 'front' : 'back'; build(); } // 앞뒤에 따라 선을 나누는 법이 달라요
  else if (a === 'add') { S.sel = i; startDraw('add'); }
  else if (a === 'up' && i > 0) { S.layers.splice(i - 1, 0, S.layers.splice(i, 1)[0]); S.sel = i - 1; build(); }
  else if (a === 'del') { S.layers.splice(i, 1); S.sel = Math.min(S.sel, S.layers.length - 1); build(); }
  else if (a === 'delFrame') { L.frames.splice(+b.dataset.f, 1); prepFrames().then(build); }
  renderLayers();
});
$('layers').addEventListener('focusin', (e) => {
  const box = e.target.closest('.layer');
  if (box && +box.dataset.i !== S.sel && e.target.dataset.k) {
    S.sel = +box.dataset.i;
    document.querySelectorAll('.layer').forEach((el) => el.classList.toggle('sel', +el.dataset.i === S.sel));
    updateAiPanel();
  }
});

function syncEdit() {
  $('editBtn').setAttribute('aria-pressed', S.edit); $('editBtn').textContent = S.edit ? '편집 끝내기' : '부위 편집';
  if (S.edit) S.uFrozen = 0;
  $('play').disabled = S.edit;
}
$('editBtn').onclick = () => { S.edit = !S.edit; if (!S.edit) endDraw(); if (S.edit && S.sel < 0 && S.layers.length) S.sel = 0; syncEdit(); renderLayers(); };
$('play').onclick = () => {
  if (S.playing) { S.uFrozen = curU(); S.playing = false; } else { S.t0 = performance.now() - S.uFrozen * S.loop * 1000; S.playing = true; }
  $('play').textContent = S.playing ? '일시정지' : '재생';
};
function setLoop(v) { const u = curU(); S.loop = v; S.t0 = performance.now() - u * S.loop * 1000; $('loop').value = v; $('loopV').textContent = `${v}초`; }
$('loop').oninput = (e) => setLoop(+e.target.value);

/* ---------- 그림 불러오기 ---------- */
async function useImage(url, name, preset, { removeWhite = false } = {}) {
  const im = await loadImg(url);
  let w = im.naturalWidth, h = im.naturalHeight; if (!w || !h) throw new Error('그림 크기를 알 수 없어요');
  const sc = Math.min(1, 1024 / Math.max(w, h)); w = Math.max(1, Math.round(w * sc)); h = Math.max(1, Math.round(h * sc));
  const c = canvas(w, h); c.getContext('2d').drawImage(im, 0, 0, w, h);
  if (removeWhite) {
    const ctx = c.getContext('2d'), id = ctx.getImageData(0, 0, w, h);
    if (removeWhiteBackground(id.data, w, h, { onlyIfOpaque: true })) { ctx.putImageData(id, 0, 0); setStatus('흰 배경을 지웠어요.'); }
  }
  if (S.ai.ctrl) S.ai.ctrl.abort(); // 다른 그림을 열면 만들던 AI 작업은 멈추고 후보도 비워요
  S.src = c; S.W = w; S.H = h; S.name = name; S.baseFill = null; S.ai.cands = []; S.ai.compare = -1; S.ai.job = null;
  const bb = alphaBBox(c) || [0, 0, w, h]; S.wholePivot = [Math.round((bb[0] + bb[2]) / 2), bb[3]];
  if (preset) { S.whole = sanitizeWhole(preset.whole); S.layers = sanitizeLayers(preset.layers, w, h); }
  else { S.whole = { motion: 'breathe', amt: 1, speed: 1 }; S.layers = []; }
  S.sel = -1;
  if (preset && preset.baseFill && (preset.baseFillKey === shapesKey(S.layers) || preset.baseFillKey === `full:${shapesKey(S.layers)}`)) {
    try { const b = await loadImg(preset.baseFill); const bc = canvas(w, h); bc.getContext('2d').drawImage(b, 0, 0, w, h); S.baseFill = { canvas: bc, png: bc.toDataURL('image/png'), key: preset.baseFillKey }; } catch { /* 없으면 기본 메우기 */ }
  }
  endDraw(); await prepFrames(); build(); renderLayers(); renderCands();
}

function renderSamples() {
  const keys = Object.keys(PRESETS);
  $('samples').innerHTML = keys.map((k) => `<button data-k="${esc(k)}" aria-pressed="false"><img src="${esc(PRESETS[k].image)}" alt="">${esc(PRESETS[k].name)}</button>`).join('') +
    '<label class="up"><input type="file" id="upIn" accept="image/png,image/webp,image/jpeg" class="vh"><span>+</span>내 그림</label>';
  $('samples').querySelectorAll('button').forEach((b) => { b.onclick = () => pick(b.dataset.k); });
  $('upIn').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const url = URL.createObjectURL(f);
    try { await useImage(url, f.name.replace(/\.[^.]+$/, '').slice(0, 60), null, { removeWhite: true }); markSample(null); setStatus('그림을 올렸어요. 움직일 부위를 그려 주세요.'); }
    catch (err) { setStatus(err.message, true); }
    finally { URL.revokeObjectURL(url); e.target.value = ''; }
  };
}
function markSample(k) { $('samples').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.k === k)); }
async function pick(k) { const p = PRESETS[k]; if (!p) return; await useImage(p.image, p.name, p); markSample(k); setStatus(''); }

/* ---------- 상태 표시와 저장 ---------- */
function setStatus(t, err) { const s = $('status'); s.textContent = t; s.classList.toggle('err', !!err); }
let previewUrl = null;
function showPreview(blob, kind) {
  const pv = $('preview'); if (previewUrl) URL.revokeObjectURL(previewUrl);
  if (kind === 'none') { pv.classList.remove('on'); pv.innerHTML = ''; previewUrl = null; return; }
  previewUrl = URL.createObjectURL(blob);
  pv.innerHTML = kind === 'video' ? `<video src="${previewUrl}" autoplay loop muted playsinline controls></video>` : `<img src="${previewUrl}" alt="내보낸 결과">`;
  pv.classList.add('on');
}
function saveFile(name, blob, kind = 'img') {
  if (kind) showPreview(blob, kind);
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  setStatus(`${name} 만들었어요.`);
}
const fname = (ext, tag = '움직임') => `${(S.name || 'character').replace(/[\\/:*?"<>|]/g, '').trim() || 'character'}-${tag}.${ext}`;
function busy(on) { ['exSvg', 'exWebp', 'exSheet', 'exVideo', 'exProj'].forEach((id) => { $(id).disabled = on; }); }
const exportSize = () => outputSize(S.W, S.H, +$('size').value || 0);

/* ---------- SVG ---------- */
function exportSvg() {
  const { W, H } = S, N = Math.max(24, Math.round(S.loop * 30)), us = [...Array(N + 1)].map((_, i) => i / N);
  const css = [], els = { back: [], front: [] }, B = S.built;
  let n = 0;
  S.layers.forEach((L, li) => {
    const z = L.z === 'back' ? 'back' : 'front', vis = us.map((u) => frameIndexAt(L, u));
    B.pieces.filter((p) => p.li === li).forEach((p) => {
      const id = `p${n++}`;
      css.push(transformCss(id, us.map((u) => pieceM(L, u, [p.cx, p.cy], p.si)), S.loop));
      const g = `<g id="${id}" class="m"><image x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" href="${p.c.toDataURL('image/png')}"/></g>`;
      if (vis.some((v) => v > 0)) { css.push(visibilityCss(`${id}v`, vis.map((v) => v === 0), S.loop)); els[z].push(`<g id="${id}v">${g}</g>`); } else els[z].push(g);
    });
    (B.frames[li] || []).forEach((fr, k) => {
      if (!fr) return;
      const id = `f${n++}`;
      css.push(transformCss(id, us.map((u) => pieceM(L, u, [fr.cx, fr.cy], 0)), S.loop));
      css.push(visibilityCss(`${id}v`, vis.map((v) => v === k + 1), S.loop));
      const c = canvas(fr.w, fr.h); c.getContext('2d').drawImage(fr.img, 0, 0);
      els[z].push(`<g id="${id}v"><g id="${id}" class="m"><image x="${fr.x}" y="${fr.y}" width="${fr.w}" height="${fr.h}" href="${c.toDataURL('image/png')}"/></g></g>`);
    });
  });
  css.push(transformCss('w', us.map(wholeM), S.loop));
  const bb = alphaBBox(B.base) || [0, 0, W, H], bc = canvas(bb[2] - bb[0], bb[3] - bb[1]);
  bc.getContext('2d').drawImage(B.base, -bb[0], -bb[1]);
  const bg = $('bg').value;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
<style>.m,#w{transform-box:view-box;transform-origin:0 0}${css.join('')}@media(prefers-reduced-motion:reduce){*{animation:none!important}}</style>
${bg !== 'none' ? `<rect width="${W}" height="${H}" fill="${esc(bg)}"/>` : ''}<g id="w">${els.back.join('')}<image x="${bb[0]}" y="${bb[1]}" width="${bc.width}" height="${bc.height}" href="${bc.toDataURL('image/png')}"/>${els.front.join('')}</g>
</svg>`;
  return new Blob([svg], { type: 'image/svg+xml' });
}
$('exSvg').onclick = () => { if (!S.built) return; busy(true); try { saveFile(fname('svg'), exportSvg()); } finally { busy(false); } };

/* ---------- 움직이는 WebP ---------- */
async function exportWebp(onp) {
  const fps = +$('fps').value, N = Math.round(S.loop * fps), bg = $('bg').value, sz = exportSize();
  const c = canvas(sz.w, sz.h), ctx = c.getContext('2d'), frames = [];
  for (let i = 0; i < N; i++) {
    render(ctx, i / N, bg, sz.k);
    const b = await toBlob(c, 'image/webp', 0.86);
    if (!b || b.type !== 'image/webp') throw new Error('이 브라우저는 WebP를 만들지 못해요. 크롬이나 엣지에서 해 주세요.');
    frames.push(frameChunks(new Uint8Array(await b.arrayBuffer())));
    if (onp) onp((i + 1) / N);
  }
  return new Blob([muxAnimatedWebp(frames, { width: sz.w, height: sz.h, durationMs: frameDurations(frames.length, S.loop * 1000), alpha: bg === 'none' })], { type: 'image/webp' });
}
$('exWebp').onclick = async () => {
  if (!S.built) return; busy(true); setStatus('WebP 만드는 중…');
  try { const b = await exportWebp((p) => setStatus(`WebP 만드는 중… ${Math.round(p * 100)}%`)); saveFile(fname('webp'), b); }
  catch (e) { setStatus(e.message || 'WebP를 만들지 못했어요.', true); } finally { busy(false); }
};

/* ---------- 스프라이트 시트 ---------- */
async function exportSheet() {
  const fps = +$('fps').value, N = Math.round(S.loop * fps), bg = $('bg').value, sz = exportSize();
  const lay = sheetLayout(N, sz.w, sz.h), sheet = canvas(lay.width, lay.height), sctx = sheet.getContext('2d');
  const f = canvas(sz.w, sz.h), fx = f.getContext('2d');
  lay.cells.forEach((cell, i) => { render(fx, i / N, bg, sz.k); sctx.drawImage(f, cell.x, cell.y); });
  const png = await toBlob(sheet, 'image/png'), image = fname('png', '시트');
  if (!png) throw new Error('브라우저가 시트를 만들지 못했어요. 크기를 줄여 보세요');
  const meta = sheetMeta({ name: S.name, image, layout: lay, fps, loopSec: S.loop });
  return { png, image, json: new Blob([JSON.stringify(meta, null, 2)], { type: 'application/json' }) };
}
$('exSheet').onclick = async () => {
  if (!S.built) return; busy(true);
  try { const r = await exportSheet(); saveFile(r.image, r.png); saveFile(fname('json', '시트'), r.json, null); setStatus(`${r.image}와 설명 JSON을 만들었어요.`); }
  catch (e) { setStatus(e.message || '시트를 만들지 못했어요.', true); } finally { busy(false); }
};

/* ---------- 영상 ---------- */
function pickMime() {
  const list = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  return window.MediaRecorder ? list.find((m) => MediaRecorder.isTypeSupported(m)) : null;
}
async function exportVideo(onp) {
  const mime = pickMime(); if (!mime) throw new Error('이 브라우저는 영상을 만들지 못해요.');
  const isMp4 = mime.startsWith('video/mp4'); let bg = $('bg').value; if (isMp4 && bg === 'none') bg = '#ffffff';
  const fps = +$('fps').value, loops = Math.max(2, Math.ceil(4 / S.loop)), total = loops * S.loop * 1000, sz = exportSize();
  const c = canvas(sz.w, sz.h), ctx = c.getContext('2d'); render(ctx, 0, bg, sz.k);
  const stream = c.captureStream(fps), rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4e6 }), parts = [];
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  const done = new Promise((r) => { rec.onstop = r; }); rec.start(250);
  const t0 = performance.now();
  await new Promise((res) => {
    const step = () => {
      const el = performance.now() - t0; render(ctx, (el / 1000 / S.loop) % 1, bg, sz.k); if (onp) onp(Math.min(1, el / total));
      if (el >= total) { res(); return; } requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  rec.stop(); await done; stream.getTracks().forEach((t) => t.stop());
  return { blob: new Blob(parts, { type: mime.split(';')[0] }), ext: isMp4 ? 'mp4' : 'webm' };
}
$('exVideo').onclick = async () => {
  if (!S.built) return; busy(true);
  try { const { blob, ext } = await exportVideo((p) => setStatus(`영상 녹화 중… ${Math.round(p * 100)}%`)); saveFile(fname(ext), blob, 'video'); }
  catch (e) { setStatus(e.message || '영상을 만들지 못했어요.', true); } finally { busy(false); }
};

/* ---------- 작업 저장 / 불러오기 ---------- */
function projectData() {
  return {
    app: 'motion-workshop', v: 2, name: S.name, image: S.src.toDataURL('image/png'), whole: S.whole, layers: S.layers, loop: S.loop,
    baseFill: S.baseFill && (S.baseFill.key === shapesKey(S.layers) || S.baseFill.key === `full:${shapesKey(S.layers)}`) ? S.baseFill.png : null,
    baseFillKey: S.baseFill ? S.baseFill.key : null,
  };
}
$('exProj').onclick = () => { if (!S.src) return; saveFile(fname('json', '작업'), new Blob([JSON.stringify(projectData())], { type: 'application/json' }), null); };
$('projIn').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    if (f.size > 40e6) throw new Error('파일이 너무 커요');
    const d = parseProject(await f.text());
    await useImage(d.image, d.name, d);
    setLoop(d.loop); markSample(null); setStatus('작업을 불러왔어요.');
  } catch (err) { setStatus(err.message ? `불러올 수 없어요: ${err.message}` : '이 파일은 불러올 수 없어요.', true); }
  finally { e.target.value = ''; }
};

/* ---------- AI 도우미 ---------- */
const FRAME_PRESETS = {
  blink: { label: '눈 감은 모습', name: '눈 감음' },
  mouth: { label: '입 벌린 모습', name: '입 벌림' },
  armUp: { label: '팔 든 모습', name: '팔 들기' },
  custom: { label: '직접 쓰기', name: '새 프레임' },
};
$('frameKind').innerHTML = Object.entries(FRAME_PRESETS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
$('frameKind').onchange = () => { $('frameTextRow').hidden = $('frameKind').value !== 'custom'; };

async function initAi() {
  const info = await getProviders(); S.ai.info = info;
  if (!info) { $('aiState').textContent = '지금은 그림 파일만 열린 상태예요. AI 도우미를 쓰려면 npm start로 열어 주세요.'; updateAiPanel(); return; }
  $('provider').innerHTML = info.providers.map((p) => `<option value="${esc(p.id)}"${p.ready ? '' : ' disabled'}>${esc(p.name)}${p.ready ? '' : ' (키 없음)'}</option>`).join('');
  const first = info.providers.find((p) => p.ready && p.id !== 'mock') || info.providers.find((p) => p.ready);
  if (first) $('provider').value = first.id;
  $('useJudge').disabled = !info.review.ready; $('useJudge').checked = info.review.ready;
  $('judgeLabel').textContent = 'AI 검토 (MCP로 부르는 AI가 비교 그림을 보고 해요)';
  $('aiState').textContent = info.providers.some((p) => p.ready && p.id !== 'mock')
    ? '그림 서비스가 준비됐어요.'
    : '새 그림은 MCP로 부르는 AI(클로드 코드, 코덱스, agy)가 그려요. 여기서는 연습용 생성기로 과정만 볼 수 있어요.';
  updateAiPanel();
}

function updateAiPanel() {
  const on = !!S.ai.info, busyNow = S.ai.busy, L = S.layers[S.sel];
  $('aiPanel').classList.toggle('off', !on);
  $('aiFill').disabled = !on || busyNow || !S.layers.length;
  $('aiFrame').disabled = !on || busyNow || !L;
  $('aiTarget').textContent = L ? `고른 부위: ${L.name}` : '먼저 움직임 칸에서 부위를 하나 골라 주세요.';
  $('aiCancel').hidden = !busyNow; $('aiRetry').disabled = busyNow;
  $('aiFillState').textContent = S.built && S.built.aiBase ? '따로 그린 몸 그림을 쓰는 중이에요.' : '';
}

/** 지금 할 일(job)을 만들고, 후보를 받아 검사합니다. */
async function runJob(job, { auto = false } = {}) {
  if (S.ai.busy && !auto) return; // 이미 만드는 중이면 또 시작하지 않아요 (두 번 돈이 나가지 않게)
  const provider = $('provider').value, info = S.ai.info.providers.find((p) => p.id === provider);
  if (!info || !info.ready) { setAiMsg('쓸 수 있는 그림 서비스가 없어요.', true); return; }
  // 시작할 때의 그림과 크기를 붙잡아 둡니다. 중간에 다른 그림을 열어도 섞이지 않게요.
  job.src = job.src || S.src; job.W = job.W || S.W; job.H = job.H || S.H;
  if (job.src !== S.src) { setAiMsg('그림이 바뀌어서 이 작업은 다시 만들 수 없어요.', true); return; }
  const { W, H } = job, ctrl = new AbortController(), signal = ctrl.signal;
  const stop = () => { if (signal.aborted) throw new DOMException('멈춤', 'AbortError'); };
  S.ai.busy = true; S.ai.job = job; S.ai.ctrl = ctrl; S.ai.cands = []; S.ai.compare = -1; renderCands(); updateAiPanel();
  setAiMsg(auto ? '후보가 모두 통과하지 못해서 한 번 더 만들어 보는 중이에요…' : 'AI가 그림을 만드는 중이에요. 보통 30초 안팎 걸려요…');
  try {
    const req = {
      provider, kind: job.kind, request: job.request, parts: job.parts, n: +$('nCand').value,
      image: padToSquare(S.src, W, H).toDataURL('image/png'),
      mask: maskCanvas(job.mask, W, H).toDataURL('image/png'),
      hint: hintCanvas(S.src, job.mask, W, H).toDataURL('image/png'),
    };
    const orig = rgbaOf(job.src);
    const res = await generate(req, signal); stop();
    const useJudge = $('useJudge').checked && S.ai.info.review.ready;
    const cands = [];
    for (const [ci, url] of res.candidates.entries()) {
      setAiMsg(`후보 ${ci + 1}/${res.candidates.length}를 원래 그림과 비교하는 중이에요…`);
      const img = await loadImg(url); stop();
      const c = unpad(img, W, H), cx = c.getContext('2d'), id = cx.getImageData(0, 0, W, H);
      if (!info.transparent) removeWhiteBackground(id.data, W, H);
      cx.putImageData(id, 0, 0);
      const cand = id.data;
      let r = analyzeCandidate({ orig, cand, mask: job.mask, W, H, kind: job.kind });
      const comp = compositeMasked(orig, cand, job.mask, W, H);
      if (useJudge) {
        try {
          const j = await judge({ kind: job.kind, request: job.request, parts: job.parts, original: job.src.toDataURL('image/png'), candidate: toCanvasRGBA(comp, W, H).toDataURL('image/png'), hint: hintCanvas(job.src, job.mask, W, H).toDataURL('image/png') }, signal);
          r = j && j.available ? mergeJudge(r, j) : { ...r, judgeError: (j && j.reason) || 'AI 검토를 쓸 수 없어요' };
        } catch (e) { if (e.name === 'AbortError') throw e; r = { ...r, judgeError: e.message }; }
      }
      cands.push({ job, orig, cand, comp, result: r, url: toCanvasRGBA(comp, W, H).toDataURL('image/png'), state: 'new' });
    }
    stop();
    S.ai.cands = cands; S.ai.compare = cands.findIndex((c) => c.result.verdict !== 'fail');
    renderCands();
    const good = cands.filter((c) => c.result.verdict !== 'fail').length;
    if (!good && !auto && $('autoRetry').checked && !signal.aborted) return await runJob(job, { auto: true });
    setAiMsg(good ? `후보 ${cands.length}개 중 ${good}개가 검사를 통과했어요. 비교해 보고 채택해 주세요.` : '모든 후보가 검사를 통과하지 못했어요. 부위 모양이나 요청을 바꿔 다시 만들어 보세요.', !good);
  } catch (e) {
    if (e.name === 'AbortError') setAiMsg('만들기를 멈췄어요.'); else setAiMsg(e.message || 'AI 그림을 만들지 못했어요.', true);
  } finally { if (S.ai.ctrl === ctrl || !S.ai.ctrl) { S.ai.busy = false; S.ai.ctrl = null; } updateAiPanel(); }
}
function setAiMsg(t, err) { const s = $('aiMsg'); s.textContent = t; s.classList.toggle('err', !!err); }

$('aiFill').onclick = () => {
  if (!S.built) return;
  const mask = dilate(S.built.region, S.W, S.H, FILL_PAD);
  runJob({ kind: 'fill', mask, parts: S.layers.map((L) => L.name), request: '', key: shapesKey(S.layers) });
};
$('aiFrame').onclick = () => {
  const L = S.layers[S.sel]; if (!L) return;
  const k = $('frameKind').value, text = ($('frameText').value || '').trim().slice(0, 200);
  if (k === 'custom' && !text) { setAiMsg('어떤 모습으로 바꿀지 적어 주세요.', true); return; }
  const mask = polygonMask(L.shapes, S.W, S.H, FRAME_PAD[k] ?? 24);
  runJob({ kind: 'frame', mask, layerRef: L, key: shapesKey([L]), preset: k, parts: [L.name], request: k === 'custom' ? text : k, name: k === 'custom' ? text.slice(0, 12) : FRAME_PRESETS[k].name });
};
$('aiRetry').onclick = () => { if (S.ai.job && !S.ai.busy) runJob(S.ai.job); };
$('aiCancel').onclick = () => { if (S.ai.ctrl) S.ai.ctrl.abort(); };

const VERDICT = { pass: ['통과', 'ok'], warn: ['살펴보기', 'warn'], fail: ['걸러짐', 'bad'] };
function renderCands() {
  const box = $('cands'), list = S.ai.cands;
  $('aiRetry').hidden = !S.ai.job;
  if (!list.length) { box.innerHTML = ''; $('compare').hidden = true; return; }
  box.innerHTML = list.map((c, i) => {
    const [label, cls] = VERDICT[c.result.verdict];
    return `<div class="cand${i === S.ai.compare ? ' on' : ''}${c.state !== 'new' ? ' done' : ''}" data-i="${i}">
      <img src="${c.url}" alt="후보 ${i + 1}">
      <div class="meta"><b>후보 ${i + 1}</b> <span class="badge ${cls}">${label} ${c.result.score}점</span>
      ${c.state === 'used' ? '<span class="badge ok">채택함</span>' : c.state === 'dropped' ? '<span class="badge">버림</span>' : ''}</div>
      <ul>${c.result.issues.map((x) => `<li class="${x.level}">${esc(x.msg)}</li>`).join('') || '<li>원래 그림과 잘 맞아요</li>'}${c.result.judgeError ? `<li class="warn">AI 검토를 하지 못했어요: ${esc(c.result.judgeError)}</li>` : ''}</ul>
      <div class="acts"><button class="small" data-a="cmp">비교</button>
      <button class="small${c.result.verdict === 'fail' ? '' : ' main'}" data-a="use" ${c.state !== 'new' ? 'disabled' : ''}>${c.result.verdict === 'fail' ? '그래도 채택' : '채택'}</button>
      <button class="small" data-a="drop" ${c.state !== 'new' ? 'disabled' : ''}>버리기</button></div></div>`;
  }).join('');
  drawCompare();
}
$('cands').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const i = +b.closest('.cand').dataset.i, c = S.ai.cands[i];
  if (b.dataset.a === 'cmp') S.ai.compare = i;
  else if (b.dataset.a === 'drop') c.state = 'dropped';
  else if (b.dataset.a === 'use') {
    if (c.result.verdict === 'fail' && !confirm('검사에서 걸러진 후보예요. 그래도 쓸까요?')) return;
    adopt(c).then((ok) => { if (ok) { c.state = 'used'; renderCands(); } });
    return;
  }
  renderCands();
});

/** 후보가 만들어진 뒤 그림이나 부위가 바뀌었으면 쓰지 않아요 (엉뚱한 곳에 붙지 않게). */
function staleReason(job) {
  if (job.src !== S.src) return '그림이 바뀌어서 이 후보는 쓸 수 없어요. 다시 만들어 주세요.';
  if (job.kind === 'fill' && job.key !== shapesKey(S.layers)) return '부위 모양이 바뀌어서 이 후보는 맞지 않아요. 다시 만들어 주세요.';
  if (job.kind === 'frame' && (!S.layers.includes(job.layerRef) || job.key !== shapesKey([job.layerRef]))) return '그 부위가 지워졌거나 모양이 바뀌어서 이 후보는 쓸 수 없어요.';
  return '';
}

async function adopt(c) {
  const job = c.job, { W, H } = job, why = staleReason(job);
  if (why) { setAiMsg(why, true); return false; }
  if (job.kind === 'fill') {
    const cv = toCanvasRGBA(c.comp, W, H);
    S.baseFill = { canvas: cv, png: cv.toDataURL('image/png'), key: job.key };
    build(); setAiMsg('AI로 메운 몸 그림을 쓰기로 했어요. 부위 모양을 바꾸면 기본 메우기로 돌아가요.');
    return true;
  }
  const L = job.layerRef;
  const cut = cutMasked(c.cand, job.mask, W, H), bb = maskBBox(job.mask, W, H); if (!bb) return false;
  const full = toCanvasRGBA(cut, W, H), crop = canvas(bb[2] - bb[0], bb[3] - bb[1]);
  crop.getContext('2d').drawImage(full, -bb[0], -bb[1]);
  const png = crop.toDataURL('image/png');
  L.frames = L.frames || [];
  L.frames.push({ name: job.name || `프레임 ${L.frames.length + 1}`, png, x: bb[0], y: bb[1], prompt: job.request });
  if (L.motion === 'blink') { L.motion = 'none'; L.frameMode = 'flash'; }
  await prepFrames(); build(); renderLayers();
  setAiMsg(`${L.name}에 "${job.name}" 프레임을 넣었어요. 움직임 칸에서 보여 주는 방식을 바꿀 수 있어요.`);
  return true;
}

function drawCompare() {
  const i = S.ai.compare, c = S.ai.cands[i], box = $('compare');
  if (!c) { box.hidden = true; return; }
  box.hidden = false;
  const { W, H } = c.job, src = c.job.src, cv = $('cmpCanvas'), x = cv.getContext('2d'); cv.width = W; cv.height = H;
  const mode = $('cmpMode').value, t = +$('cmpMix').value;
  $('cmpMix').disabled = mode !== 'mix';
  x.clearRect(0, 0, W, H);
  if (mode === 'orig') x.drawImage(src, 0, 0);
  else if (mode === 'cand') x.putImageData(new ImageData(new Uint8ClampedArray(c.comp), W, H), 0, 0);
  else if (mode === 'raw') x.putImageData(new ImageData(new Uint8ClampedArray(c.cand), W, H), 0, 0);
  else if (mode === 'diff') x.putImageData(new ImageData(diffImage(c.orig, c.cand, c.job.mask, W, H), W, H), 0, 0);
  else { x.globalAlpha = 1; x.drawImage(src, 0, 0); x.globalAlpha = t; x.drawImage(toCanvasRGBA(c.comp, W, H), 0, 0); x.globalAlpha = 1; }
  $('cmpTitle').textContent = `후보 ${i + 1} 비교`;
}
$('cmpMode').onchange = drawCompare;
$('cmpMix').oninput = drawCompare;

/* ---------- 시작 ---------- */
async function start() {
  try { PRESETS = await (await fetch('samples/presets.json')).json(); }
  catch { setStatus('샘플을 불러오지 못했어요. README의 실행 방법대로 열어 주세요.', true); PRESETS = {}; }
  renderSamples(); renderLayers(); syncEdit();
  const first = Object.keys(PRESETS)[0];
  if (first) await pick(first).catch((e) => setStatus(e.message, true));
  requestAnimationFrame(loop);
  initAi();
}
window.__studio = { S, render, build, exportSvg, exportWebp, exportSheet, exportVideo, pick, drawList, projectData, adopt, runJob };
start();
