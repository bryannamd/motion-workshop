// 레이어 검사와 고치기.
// 1) 부위 레이어를 따로 다시 그린 뒤 다시 붙여 프레임마다 그려 보고,
// 2) 원래 캐릭터 그림과 외곽선을 비교해 어색한 곳(선 끝이 튀어나온 곳, 작은 점, 새로 생기거나 없어진 선)을 찾아 레이어별로 나누고,
// 3) 문제가 있는 레이어만 다시 그리는 방법을 바꿔 가며 다시 비교해 가장 깨끗한 쪽을 고릅니다.
import { build, renderFrame, drawList, projectImage, snapAnalysis } from './project.js';
import { drawTransformed, blank, disc, hstack, resize, crop, flatten, text as drawText } from './raster.js';
import { staticLayer } from '../web/js/layers.js';

const DARK = 95;

/** 흰 바탕에 얹었을 때 어두운 선인 곳 */
function darkMask(img) {
  const n = img.width * img.height, m = new Uint8Array(n), d = img.data;
  for (let i = 0; i < n; i++) {
    const a = d[i * 4 + 3] / 255, l = (0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]) * a + 255 * (1 - a);
    m[i] = l < DARK ? 1 : 0;
  }
  return m;
}

/** 선을 1픽셀로 가늘게(장-수엔 방식) */
function thin(m, W, H) {
  const a = Uint8Array.from(m);
  let changed = true;
  while (changed) {
    changed = false;
    for (const step of [0, 1]) {
      const del = [];
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        const i = y * W + x; if (!a[i]) continue;
        const p2 = a[i - W], p3 = a[i - W + 1], p4 = a[i + 1], p5 = a[i + W + 1], p6 = a[i + W], p7 = a[i + W - 1], p8 = a[i - 1], p9 = a[i - W - 1];
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9; if (B < 2 || B > 6) continue;
        const s = [p2, p3, p4, p5, p6, p7, p8, p9, p2]; let A = 0; for (let k = 0; k < 8; k++) if (!s[k] && s[k + 1]) A++;
        if (A !== 1) continue;
        if (step === 0 ? (p2 * p4 * p6 || p4 * p6 * p8) : (p2 * p4 * p8 || p2 * p6 * p8)) continue;
        del.push(i);
      }
      for (const i of del) a[i] = 0;
      if (del.length) changed = true;
    }
  }
  return a;
}

/** 선 끝점과 작은 점의 자리 */
export function lineFlaws(img, lw) {
  const W = img.width, H = img.height, m = darkMask(img), t = thin(m, W, H), ends = [], dots = [];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x; if (!t[i]) continue;
    let nb = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && t[i + dy * W + dx]) nb++;
    if (nb === 1) ends.push([x, y]);
  }
  const seen = new Uint8Array(W * H), lim = lw * lw * 2;
  for (let s = 0; s < W * H; s++) {
    if (!m[s] || seen[s]) continue;
    let n = 0, sx = 0, sy = 0; const st = [s]; seen[s] = 1;
    while (st.length) {
      const j = st.pop(), x = j % W, y = (j - x) / W; n++; sx += x; sy += y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const q = yy * W + xx; if (m[q] && !seen[q]) { seen[q] = 1; st.push(q); }
      }
    }
    if (n < lim) dots.push([Math.round(sx / n), Math.round(sy / n)]);
  }
  return { ends, dots, dark: m };
}

/** 시점 u에서 레이어마다 덮는 곳(문제를 레이어에 나눠 주는 데 써요). 몸은 -1.
 * 조각마다 옮기는 행렬도 돌려줘요(원래 그림의 선 끝이 움직인 뒤 어디로 가는지 알려고). */
function coverage(project, u, { occlude = false } = {}) {
  const { W, H } = build(project), L = drawList(project, u), owner = new Int16Array(W * H).fill(-1), piece = new Int16Array(W * H).fill(-1), mats = new Map();
  const one = (e) => {
    const li = e.piece.li;
    if (li === undefined) return; // 감은 눈 그림 같은 프레임은 몸 쪽으로 봐요
    const id = li * 64 + (e.piece.si || 0);
    mats.set(id, e.m);
    const buf = new Float32Array(W * H * 4);
    drawTransformed(buf, W, H, e.piece, e.x, e.y, e.m);
    for (let i = 0; i < W * H; i++) if (buf[i * 4 + 3] > 0.05) { owner[i] = li; piece[i] = id; }
  };
  for (const e of L.back) one(e);
  // occlude: 몸 뒤 조각이 몸 그림에 덮인 곳은 보이지 않는 것으로 쳐요(보이는 곳을 셀 때). 흠을 나눌 때는 끄고, 몸 뒤 조각 둘레 흠도 그 조각 몫으로 봐요.
  if (occlude) {
  const body = new Float32Array(W * H * 4);
  drawTransformed(body, W, H, build(project).basePiece, 0, 0, L.wm);
  for (let i = 0; i < W * H; i++) if (body[i * 4 + 3] > 0.5) { owner[i] = -1; piece[i] = -1; }
  }
  for (const e of L.front) one(e);
  return { owner, piece, mats, wm: L.wm };
}

const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** 원래 그림의 점들이 시점 u에 있을 자리 (가만히 있을 때 덮던 조각을 따라 움직여요) */
function moved(pts, restPiece, cov, W) {
  return pts.map(([x, y]) => apply(cov.mats.get(restPiece[y * W + x]) || cov.wm, x + 0.5, y + 0.5).map((v) => v - 0.5));
}

const near = (pts, x, y, r) => pts.some(([u, v]) => Math.abs(u - x) <= r && Math.abs(v - y) <= r);

/**
 * 레이어 검사. frames장으로 나눠 그려서 원래 그림보다 늘어난 선 끝과 점을 찾고, 가만히 있는 장면의 외곽선을 원래 그림과 비교해요.
 * 돌려주는 값: { score, rest: { added, lost }, frames: [{ u, spots }], layers: [{ name, score, ends, dots, added, lost }] }
 */
export function checkProject(project, { frames = 12 } = {}) {
  const src = projectImage(project), A = snapAnalysis(project), lw = Math.max(2, A.line || 3), W = src.width, H = src.height;
  const base = lineFlaws(src, lw), names = project.layers.map((L) => L.name);
  const per = names.map((name) => ({ name, ends: 0, dots: 0, added: 0, lost: 0 }));
  const body = { name: '몸', ends: 0, dots: 0, added: 0, lost: 0 };
  const at = (li) => (li >= 0 ? per[li] : body);
  const out = { frames: [], rest: null };

  // 1. 가만히 있는 장면과 원래 그림의 외곽선 비교
  const still = restProject(project), restImg = renderFrame(still, 0), restDark = darkMask(restImg);
  const restCov = coverage(still, 0), own = restCov.owner, grow = (m, r) => { const o = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { if (!m[y * W + x]) continue; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H) o[yy * W + xx] = 1; } } return o; };
  const srcNear = grow(base.dark, 1), restNear = grow(restDark, 1), added = [], lost = [];
  for (let i = 0; i < W * H; i++) {
    if (restDark[i] && !srcNear[i]) { added.push(i); at(own[i]).added++; }
    if (base.dark[i] && !restNear[i]) { lost.push(i); at(own[i]).lost++; }
  }
  out.rest = { added: added.length, lost: lost.length, addedPx: added, lostPx: lost };

  // 2. 움직이는 동안 늘어난 선 끝과 점
  for (let f = 0; f < frames; f++) {
    const u = f / frames, img = renderFrame(project, u), fl = lineFlaws(img, lw), cov = coverage(project, u), owner = cov.owner, spots = [];
    // 원래 그림에도 있던 끝점(눈 선 끝 등)은 빼요. 원래 끝점을 그 자리를 덮던 조각(또는 몸)과 함께 옮긴 뒤, 가까이(선 굵기 2배)에 있으면 같은 것으로 봐요.
    const ends0 = moved(base.ends, restCov.piece, cov, W), dots0 = moved(base.dots, restCov.piece, cov, W);
    for (const [x, y] of fl.ends) if (!near(ends0, x, y, lw * 2)) { const li = owner[y * W + x]; at(li).ends++; spots.push({ x, y, kind: 'end', layer: li }); }
    for (const [x, y] of fl.dots) if (!near(dots0, x, y, lw * 2)) { const li = owner[y * W + x]; at(li).dots++; spots.push({ x, y, kind: 'dot', layer: li }); }
    out.frames.push({ u, spots, img });
  }
  const sc = (p) => p.ends + p.dots * 2 + Math.round((p.added + p.lost) / (lw * 4));
  for (const p of [...per, body]) p.score = sc(p);
  out.layers = per; out.body = body;
  out.score = [...per, body].reduce((s, p) => s + p.score, 0);
  return out;
}

/** 모든 움직임을 멈춘 복사본(가만히 있는 장면) */
function restProject(project) {
  const p = { ...project, whole: { ...project.whole, motion: 'none' }, layers: project.layers.map((L) => ({ ...L, amt: 0, motion: L.motion === 'blink' ? 'none' : L.motion })) };
  // 조각은 원래 작업과 같게 둬요(멈춘다고 자르기가 바뀌면 안 되니까요)
  p._built = build(project);
  return p;
}

/** 레이어마다 시험해 볼 다시 그리기 방법 */
export const REDRAW_OPTIONS = [
  { smooth: 1, seam: 'line' },
  { smooth: 0.5, seam: 'line' },
  { smooth: 1.5, seam: 'line' },
  { smooth: 1, seam: 'open' },
  { smooth: 1, seam: 'keep' },
  { smooth: 0.5, seam: 'keep' },
  false, // 잘라 낸 그대로
];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fresh = (project) => { delete project._built; return project; };

/**
 * 고치기 반복: 검사 → 문제가 가장 큰 레이어부터 다시 그리는 방법을 바꿔 다시 검사 → 나아지면 남기기. rounds번 되풀이해요.
 * project.layers[].redraw 를 바꿔 둡니다. 돌려주는 값: { before, after, steps: [{ layer, from, to, score }] }
 */
export function refineProject(project, { frames = 8, rounds = 2, onStep } = {}) {
  let best = checkProject(fresh(project), { frames });
  const before = best, steps = [];
  for (let r = 0; r < rounds; r++) {
    let improved = false;
    const order = project.layers.map((L, li) => ({ li, s: best.layers[li].score })).filter(({ li }) => !staticLayer(project.layers[li])).sort((a, b) => b.s - a.s);
    for (const { li } of order) {
      const L = project.layers[li], start = L.redraw;
      let pick = start;
      for (const opt of REDRAW_OPTIONS) {
        if (same(opt, pick)) continue;
        L.redraw = opt;
        const c = checkProject(fresh(project), { frames });
        if (c.score < best.score) { best = c; pick = opt; improved = true; }
        if (onStep) onStep({ layer: L.name, opt, score: c.score, best: best.score });
      }
      L.redraw = pick; fresh(project);
      if (!same(pick, start)) steps.push({ layer: L.name, from: start, to: pick, score: best.score });
    }
    if (!improved) break;
  }
  fresh(project);
  return { before, after: best, steps };
}

/** 검사 결과 그림: 문제가 많은 프레임을 골라 문제 자리에 빨간(선 끝)·파란(점) 동그라미를 그려요. 마지막 칸은 원래 그림과 다른 외곽선. */
export function checkSheet(project, result, { cells = 4, size = 256 } = {}) {
  const src = projectImage(project), W = src.width, H = src.height;
  const worst = result.frames.slice().sort((a, b) => b.spots.length - a.spots.length).slice(0, cells).sort((a, b) => a.u - b.u);
  const tiles = worst.map((f) => {
    const im = flatten(f.img, [255, 255, 255]);
    for (const s of f.spots) disc(im, s.x, s.y, 5, s.kind === 'end' ? [230, 30, 30] : [30, 90, 230], 0.55);
    drawText(im, 6, 6, `${Math.round(f.u * 100)}%`, [20, 20, 20], 2);
    return resize(im, size, Math.round(size * H / W));
  });
  const rest = flatten(src, [255, 255, 255]);
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) rest.data[i * 4 + c] = 255 - (255 - rest.data[i * 4 + c]) * 0.3;
  for (const i of result.rest.addedPx) { rest.data[i * 4] = 230; rest.data[i * 4 + 1] = 30; rest.data[i * 4 + 2] = 30; }
  for (const i of result.rest.lostPx) { rest.data[i * 4] = 30; rest.data[i * 4 + 1] = 90; rest.data[i * 4 + 2] = 230; }
  tiles.push(resize(rest, size, Math.round(size * H / W)));
  return hstack(tiles, { gap: 6, bg: [235, 235, 235] });
}

/* ---------- AI가 다시 그린 레이어 비교 ---------- */

const bboxOf = (m, W, H) => { let x0 = W, y0 = H, x1 = -1, y1 = -1; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1]; };

/** 그림을 알파가 있는 곳만 잘라 레이어 그림({ png용 img, x, y })으로 */
export function cropToAlpha(rgba, W, H) {
  const m = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) m[i] = rgba[i * 4 + 3] > 8 ? 1 : 0;
  const bb = bboxOf(m, W, H); if (!bb) return null;
  return { img: crop({ width: W, height: H, data: rgba }, bb[0], bb[1], bb[2] - bb[0], bb[3] - bb[1]), x: bb[0], y: bb[1] };
}

/**
 * AI가 통째로 다시 그린 레이어(cand: 원래 그림 크기 RGBA)를 검사해요.
 * 1) 원래 그림과 겹쳐 보기: 지금 보이는 부위 모양을 덮는지, 색이 같은지, 바깥(다른 부위·배경)에 그리지 않았는지
 * 2) 붙여서 움직여 보기: 이 그림으로 바꿨을 때 프레임 검사 점수가 지금보다 나은지
 * allowed: 그려도 되는 곳(1). 돌려주는 값: { verdict, score, issues, metrics, before, after, sheet }
 */
export function compareLayer(project, li, cand, allowed, { frames = 8 } = {}) {
  const src = projectImage(project), W = src.width, H = src.height, L = project.layers[li];
  const lw = Math.max(2, snapAnalysis(project).line || 3), B = build(project), cut = new Uint8Array(W * H);
  for (const c of B.cuts) if (c.li === li) for (let i = 0; i < W * H; i++) if (c.mask[i]) cut[i] = 1;
  let cutN = 0, covered = 0, diffSum = 0, diffN = 0, outside = 0, total = 0, extra = 0;
  const near = new Uint8Array(W * H); // 지금 모양 둘레(선 굵기 2배)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (cut[y * W + x]) {
    const r = lw * 2; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H) near[yy * W + xx] = 1; }
  }
  for (let i = 0; i < W * H; i++) {
    const a = cand[i * 4 + 3];
    if (a > 8) { total += a; if (!allowed[i]) outside += a; }
    if (cut[i] && src.data[i * 4 + 3] > 128) {
      cutN++;
      if (a > 128) {
        covered++;
        if (a > 200 && src.data[i * 4 + 3] > 200) { diffSum += (Math.abs(cand[i * 4] - src.data[i * 4]) + Math.abs(cand[i * 4 + 1] - src.data[i * 4 + 1]) + Math.abs(cand[i * 4 + 2] - src.data[i * 4 + 2])) / (3 * 255); diffN++; }
      }
    } else if (a > 128 && !near[i]) extra++;
  }
  const m = { coverage: cutN ? covered / cutN : 0, colorDiff: diffN ? diffSum / diffN : 1, outside: total ? outside / total : 1, extra: cutN ? extra / cutN : 0 };
  const issues = [];
  if (!total) issues.push({ level: 'fail', msg: '그림이 비어 있어요(모두 투명)' });
  if (m.outside > 0.03) issues.push({ level: 'fail', msg: `그려도 되는 곳 밖에 그린 부분이 ${(m.outside * 100).toFixed(0)}%예요. 이 부위만 그려 주세요` });
  if (m.coverage < 0.8) issues.push({ level: 'fail', msg: `지금 보이는 부위 모양의 ${(m.coverage * 100).toFixed(0)}%만 덮어요. 자리나 크기가 어긋났을 수 있어요` });
  else if (m.coverage < 0.93) issues.push({ level: 'warn', msg: `지금 보이는 부위 모양의 ${(m.coverage * 100).toFixed(0)}%를 덮어요` });
  if (m.colorDiff > 0.22) issues.push({ level: 'fail', msg: '색이나 그림체가 원래 그림과 많이 달라요' });
  else if (m.colorDiff > 0.1) issues.push({ level: 'warn', msg: '색이 원래 그림과 조금 달라요' });
  if (L.z !== 'back' && m.extra > 0.12) issues.push({ level: 'warn', msg: `원래 모양보다 ${(m.extra * 100).toFixed(0)}% 크게 그렸어요. 몸 앞 부위라 가만히 있을 때도 보여요` });

  // 붙여서 움직여 보기
  const before = checkProject(fresh(project), { frames });
  const piece = cropToAlpha(cand, W, H);
  let after = null;
  if (piece && !issues.some((x) => x.level === 'fail')) {
    project._spriteOverride = { li, img: piece.img, x: piece.x, y: piece.y }; // 저장하지 않고 잠깐만 바꿔 끼워 봐요
    try { after = checkProject(fresh(project), { frames }); } finally { delete project._spriteOverride; fresh(project); }
    const lb = before.layers[li].score, la = after.layers[li].score;
    m.scoreBefore = before.score; m.scoreAfter = after.score; m.layerBefore = lb; m.layerAfter = la;
    if (after.score > before.score) issues.push({ level: 'warn', msg: `움직임 검사 점수가 나빠져요(${before.score} → ${after.score}, 낮을수록 좋아요)` });
    else if (after.score === before.score && la >= lb) issues.push({ level: 'warn', msg: `움직임 검사 점수가 그대로예요(${before.score})` });
  }
  const fail = issues.some((x) => x.level === 'fail'), warn = issues.some((x) => x.level === 'warn');
  const score = Math.round(100 * m.coverage * Math.max(0, 1 - m.colorDiff * 2) * Math.max(0, 1 - m.outside * 5));
  return { verdict: fail ? 'fail' : warn ? 'warn' : 'pass', score, issues, metrics: m, before, after, piece, sheet: layerSheet(project, li, cand, before, after) };
}

/** 레이어 비교 그림: [원래 그림 | 새 레이어만 | 가만히 있는 장면(새 레이어) | 가장 흠이 많던 프레임: 지금 → 새 레이어], 부위 둘레를 확대해요. */
function layerSheet(project, li, cand, before, after, size = 220) {
  const src = projectImage(project), W = src.width, H = src.height, B = build(project);
  const m = new Uint8Array(W * H); for (const c of B.cuts) if (c.li === li) for (let i = 0; i < W * H; i++) if (c.mask[i] || cand[i * 4 + 3] > 8) m[i] = 1;
  const bb = bboxOf(m, W, H) || [0, 0, W, H], pad = Math.round(Math.max(bb[2] - bb[0], bb[3] - bb[1]) * 0.35);
  const x0 = Math.max(0, bb[0] - pad), y0 = Math.max(0, bb[1] - pad), x1 = Math.min(W, bb[2] + pad), y1 = Math.min(H, bb[3] + pad);
  const z = size / Math.max(x1 - x0, y1 - y0), w = Math.round((x1 - x0) * z), h = Math.round((y1 - y0) * z);
  const tile = (img, label, spots) => {
    const im = flatten(img, [255, 255, 255]);
    for (const s of spots || []) disc(im, s.x, s.y, 4, s.kind === 'end' ? [230, 30, 30] : [30, 90, 230], 0.6);
    const t = resize(crop(im, x0, y0, x1 - x0, y1 - y0), w, h);
    drawText(t, 4, 4, label, [20, 20, 20], 1);
    return t;
  };
  const worst = (r) => r && r.frames.slice().sort((a, b) => b.spots.filter((s) => s.layer === li).length - a.spots.filter((s) => s.layer === li).length)[0];
  const wb = worst(before), wa = after && after.frames.find((f) => f.u === (wb ? wb.u : 0));
  const tiles = [tile(src, 'ORIGINAL'), tile({ width: W, height: H, data: cand }, 'NEW LAYER')];
  if (wb) tiles.push(tile(wb.img, `NOW ${Math.round(wb.u * 100)}%`, wb.spots));
  if (wa) tiles.push(tile(wa.img, `NEW ${Math.round(wa.u * 100)}%`, wa.spots));
  return hstack(tiles, { gap: 6, bg: [235, 235, 235] });
}

/**
 * 움직이는 동안 이 부위에서 한 번이라도 보이는 곳(가만히 있는 자리 기준, 1=보임).
 * 그려도 되는 곳(allowed)을 꽉 채운 판을 부위 자리에 끼워 프레임마다 그려 보고, 보인 픽셀을 거꾸로 옮겨 모아요.
 * 몸 뒤 부위라면 가만히 있을 때 가려졌다가 움직일 때 드러나는 곳까지 포함돼요. 부르는 AI가 꼭 깨끗하게 그려야 할 곳이에요.
 */
export function seenMask(project, li, allowed, { frames = 12 } = {}) {
  const src = projectImage(project), W = src.width, H = src.height;
  const bb = bboxOf(allowed, W, H); if (!bb) return new Uint8Array(W * H);
  const plate = blank(bb[2] - bb[0], bb[3] - bb[1]);
  for (let y = bb[1]; y < bb[3]; y++) for (let x = bb[0]; x < bb[2]; x++) if (allowed[y * W + x]) { const j = ((y - bb[1]) * plate.width + (x - bb[0])) * 4; plate.data[j] = plate.data[j + 1] = plate.data[j + 2] = 128; plate.data[j + 3] = 255; }
  const out = new Uint8Array(W * H), id = li * 64;
  project._spriteOverride = { li, img: plate, x: bb[0], y: bb[1] };
  try {
    for (let f = 0; f < frames; f++) {
      const cov = coverage(fresh(project), f / frames, { occlude: true }), m = cov.mats.get(id); if (!m) continue;
      const det = m[0] * m[3] - m[1] * m[2]; if (Math.abs(det) < 1e-9) continue;
      for (let i = 0; i < W * H; i++) {
        if (cov.piece[i] !== id) continue;
        const px = (i % W) + 0.5 - m[4], py = Math.floor(i / W) + 0.5 - m[5];
        const x = Math.floor((m[3] * px - m[2] * py) / det), y = Math.floor((-m[1] * px + m[0] * py) / det);
        if (x >= 0 && y >= 0 && x < W && y < H && allowed[y * W + x]) out[y * W + x] = 1;
      }
    }
  } finally { delete project._spriteOverride; fresh(project); }
  return out;
}

/**
 * 부르는 AI가 통째로 다시 그린 몸 레이어(comp: 원래 그림 크기 RGBA, 고른 곳 밖은 원래 그림)를 끼워 움직여 보고 지금과 비교해요.
 * full이면 몸 뒤 부위 자리도 이 그림 그대로 써요. 돌려주는 값: { before, after, sheet }
 */
export function compareBody(project, comp, { full = true, frames = 8 } = {}) {
  const src = projectImage(project), W = src.width, H = src.height;
  const before = checkProject(fresh(project), { frames });
  project._baseOverride = { img: { width: W, height: H, data: comp }, full };
  let after;
  try { after = checkProject(fresh(project), { frames }); } finally { delete project._baseOverride; fresh(project); }
  const worst = before.frames.slice().sort((a, b) => b.spots.filter((s) => s.layer < 0).length - a.spots.filter((s) => s.layer < 0).length)[0];
  const wa = after.frames.find((f) => f.u === worst.u), size = 260;
  const tile = (img, label, spots) => {
    const im = flatten(img, [255, 255, 255]);
    for (const s of spots || []) disc(im, s.x, s.y, 4, s.kind === 'end' ? [230, 30, 30] : [30, 90, 230], 0.6);
    const t = resize(im, size, Math.round(size * H / W)); drawText(t, 4, 4, label, [20, 20, 20], 1); return t;
  };
  const sheet = hstack([tile(src, 'ORIGINAL'), tile({ width: W, height: H, data: comp }, 'NEW BODY'), tile(worst.img, `NOW ${Math.round(worst.u * 100)}%`, worst.spots), tile(wa.img, `NEW ${Math.round(wa.u * 100)}%`, wa.spots)], { gap: 6, bg: [235, 235, 235] });
  return { before, after, sheet };
}
