// 부위를 그림의 외곽선에 맞춰 자르는 계산 ("외곽선 맞춤").
// 사람이나 AI가 대충 그린 다각형을 받아, 그 안에서 실제로 그 부위에 속한 픽셀만 고릅니다.
//  1) 그림을 어두운 선(외곽선), 밝은 색 면, 투명한 곳으로 나누고 색 면마다 번호를 붙여요.
//  2) 다각형 안에 절반 넘게 들어온 색 면은 통째로 부위에 넣어요(팔, 물음표, 날개처럼 선으로 둘러싸인 조각).
//     절반이 안 되더라도 다각형 안의 대부분을 차지하는 색 면은 다각형 경계에서 잘라 넣어요
//     (몸과 선 없이 이어진 손이나 꼬리). 다각형이 몸을 조금 넘어간 정도면 몸은 들어가지 않아요.
//  3) 고른 색 면에서 선 굵기만큼만 어두운 선을 따라 넓혀서, 부위의 외곽선은 함께 가져가고
//     다른 색 면(몸)은 한 픽셀도 넣지 않아요.
//  4) 부위 안에 갇힌 작은 구멍(눈의 반짝임 같은 것)은 메워요.
// DOM 없이 Uint8ClampedArray만 다루므로 화면과 Node(명령줄, MCP)에서 똑같이 씁니다.

import { polygonMask, chamfer, invert, dilate, fillHiddenRGBA } from './fill.js';

export const DARK_LUMA = 95;   // 이보다 어두우면 선으로 봐요 (0~255)
const TINY = 12;
export const COLOR_STEP = 48;  // 이웃 픽셀의 RGB 차이 합이 이보다 크면 다른 색 면으로 나눠요
const LIGHT_ALPHA = 200, DARK_ALPHA = 40, SEEN_ALPHA = 8;
export const WHOLE_FRAC = 0.75; // 색 면이 다각형 안에 이만큼 들어오면 통째로
export const HALF_FRAC = 0.5;   // 이만큼 들어오면 다각형 경계에서 잘라서
export const CUT_SHARE = 0.25;  // 다각형 안 불투명 픽셀 중 이만큼을 차지하면 경계에서 잘라서
export const EDGE_SHARE = 0.5;  // 단, 다각형 둘레를 이보다 많이 둘러싼 색 면(눈을 감싼 얼굴)은 자르지 않아요
/** 메운 곳 안에서 두 색 면 사이에 선을 그을 만큼 색이 달라야 하는 정도(RGB 차이 합). */
export const SPLIT_COLOR = 60;
export const OWN_SHARE = 0.2;   // 통째로 고른 부위가 이만큼 넘으면, 몸처럼 대부분 바깥에 있는 색 면은 자르지 않아요

/**
 * 4방향(또는 8방향)으로 이어진 1들에 번호를 붙입니다. [번호 배열, 개수, 크기 배열]
 * same(i, j)를 주면 그 값이 참인 이웃끼리만 이어요(색이 갑자기 바뀌는 곳에서 나누기).
 */
export function labelMask(m, W, H, eight = false, same = null) {
  const lab = new Int32Array(W * H), sizes = [0], stack = new Int32Array(W * H);
  let n = 0;
  for (let s = 0; s < W * H; s++) {
    if (!m[s] || lab[s]) continue;
    n++; let top = 0, cnt = 0; stack[top++] = s; lab[s] = n;
    while (top) {
      const i = stack[--top], x = i % W, y = (i - x) / W; cnt++;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || (!eight && dx && dy)) continue;
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const j = yy * W + xx;
        if (m[j] && !lab[j] && (!same || same(i, j))) { lab[j] = n; stack[top++] = j; }
      }
    }
    sizes.push(cnt);
  }
  return [lab, n, sizes];
}

/** 그림 한 장을 한 번만 분석해 둡니다. 부위가 여러 개여도 이걸 같이 써요. */
export function analyze(rgba, W, H, darkLuma = DARK_LUMA) {
  const n = W * H, dark = new Uint8Array(n), light = new Uint8Array(n), seen = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4 + 3];
    if (a <= SEEN_ALPHA) continue;
    seen[i] = 1;
    const l = 0.3 * rgba[i * 4] + 0.59 * rgba[i * 4 + 1] + 0.11 * rgba[i * 4 + 2];
    if (a > DARK_ALPHA && l < darkLuma) dark[i] = 1;
    else if (a > LIGHT_ALPHA) light[i] = 1;
  }
  // 선 없이 색만 바뀌는 경계(노란 눈동자와 흰 털)에서도 나눠요. 부드러운 음영은 한 면으로 이어집니다.
  const same = (i, j) => Math.abs(rgba[i * 4] - rgba[j * 4]) + Math.abs(rgba[i * 4 + 1] - rgba[j * 4 + 1]) + Math.abs(rgba[i * 4 + 2] - rgba[j * 4 + 2]) <= COLOR_STEP;
  const [lab, nLab, sizes] = labelMask(light, W, H, false, same);
  // 선과 색 사이의 흐린 테두리에 생긴 아주 작은 조각은 색 면으로 치지 않아요(선처럼 다뤄요)
  for (let i = 0; i < n; i++) if (lab[i] && sizes[lab[i]] < TINY) lab[i] = 0;
  // 색 면 둘레 중 다른 색 면과 선 없이 바로 맞닿은 비율. 볼터치처럼 얼굴에 번진 색은 높고,
  // 선으로 둘러싸인 팔이나 날개는 낮아요.
  const rim = new Int32Array(nLab + 1), touch = new Int32Array(nLab + 1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, l = lab[i]; if (!l) continue;
    let edge = false, other = false;
    for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) {
      if (j < 0) { edge = true; continue; }
      if (lab[j] !== l) { edge = true; if (lab[j]) other = true; }
    }
    if (edge) { rim[l]++; if (other) touch[l]++; }
  }
  const blended = new Uint8Array(nLab + 1);
  for (let l = 1; l <= nLab; l++) if (rim[l] && touch[l] > rim[l] * 0.5) blended[l] = 1;
  const [dlab, nDark, dsizes] = labelMask(dark, W, H, true);
  const line = lineWidth(dark, W, H);
  // 선 끝의 작은 틈을 메운 채로 한 번 더 나눠 둡니다. 몸 위에 그린 주먹처럼 외곽선이 살짝 열린 부위를 찾을 때 써요.
  const gap = Math.max(2, Math.round(line / 2)), near = dilate(dark, W, H, gap), closed = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (light[i] && !near[i]) closed[i] = 1;
  const [lab2, nLab2, sizes2] = labelMask(closed, W, H, false, same);
  // 넓혀 갈 수 있는 픽셀: 선, 그리고 선이나 투명한 곳 바로 옆의 흐린 테두리. 색 면 사이의 번진 색은 밟지 않아요.
  const nearLine = dilate(dark, W, H, 2), free = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (seen[i] && !lab[i] && (dark[i] || nearLine[i] || rgba[i * 4 + 3] <= LIGHT_ALPHA)) free[i] = 1;
  return { W, H, seen, dark, free, lab, nLab, sizes, blended, dlab, nDark, dsizes, line, gap, lab2, nLab2, sizes2 };
}

/**
 * 외곽선 굵기를 어림합니다. 어두운 픽셀 안에서 "가장자리까지의 거리"가 가장 큰 곳(선의 한가운데)을 모아
 * 그 값의 상위 25% 지점을 두 배 합니다. 굵은 줄무늬가 섞여 있어도 가는 외곽선이 대부분이면 외곽선 굵기가 나와요.
 */
export function lineWidth(dark, W, H) {
  const d = chamfer(invert(dark), W, H), ridge = [];
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x; if (!dark[i]) continue;
    const v = d[i];
    if (v >= d[i - 1] && v >= d[i + 1] && v >= d[i - W] && v >= d[i + W] && v >= d[i - W - 1] && v >= d[i - W + 1] && v >= d[i + W - 1] && v >= d[i + W + 1]) ridge.push(v);
  }
  if (ridge.length < 30) return 4;
  ridge.sort((p, q) => p - q);
  return Math.max(2, Math.min(24, Math.round(2 * ridge[Math.floor(ridge.length * 0.75)])));
}

// 고른 곳에서 허용된 픽셀만 밟으며 r 픽셀 안쪽까지 넓힙니다(4방향과 8방향을 번갈아, 거의 원 모양).
function growWithin(sel, allowed, W, H, r, box) {
  const [bx0, by0, bx1, by1] = box;
  let front = [];
  for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) if (sel[y * W + x]) front.push(y * W + x);
  for (let step = 0; step < r && front.length; step++) {
    const diag = step % 2 === 0, next = [];
    for (const i of front) {
      const x = i % W, y = (i - x) / W;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || (!diag && dx && dy)) continue;
        const xx = x + dx, yy = y + dy;
        if (xx < bx0 || yy < by0 || xx >= bx1 || yy >= by1) continue;
        const j = yy * W + xx;
        if (!sel[j] && allowed(j)) { sel[j] = 1; next.push(j); }
      }
    }
    front = next;
  }
}

// box 안에서, box 가장자리에 닿지 않고 maxArea 이하인 빈 곳을 메웁니다.
function fillHoles(m, W, H, box, maxArea) {
  const [x0, y0, x1, y1] = box, w = x1 - x0, h = y1 - y0, inv = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) inv[y * w + x] = m[(y0 + y) * W + x0 + x] ? 0 : 1;
  const [lab, n, sizes] = labelMask(inv, w, h, false), edge = new Uint8Array(n + 1);
  for (let x = 0; x < w; x++) { edge[lab[x]] = 1; edge[lab[(h - 1) * w + x]] = 1; }
  for (let y = 0; y < h; y++) { edge[lab[y * w]] = 1; edge[lab[y * w + w - 1]] = 1; }
  for (let i = 0; i < w * h; i++) { const l = lab[i]; if (l && !edge[l] && sizes[l] <= maxArea) m[(y0 + ((i / w) | 0)) * W + x0 + (i % w)] = 1; }
}

/**
 * 다각형 하나를 외곽선에 맞춘 마스크로 바꿉니다.
 * 돌려주는 값: { mask(W*H, 1=부위), box:[x0,y0,x1,y1], count, mode:'snap'|'polygon' }
 * 맞출 근거가 거의 없으면(선이 없는 사진 등) mode:'polygon'으로 다각형을 그대로 씁니다.
 */
/**
 * 부위 옆에 붙어 남는 부스러기(외곽선 조각, 흐린 테두리 몇 픽셀)를 부위에 넣어요.
 * 부위를 떼어 내면 몸에서 떨어져 혼자 떠 있게 될 작은 덩어리만 넣고, 몸으로 이어지는 덩어리는 건드리지 않아요.
 */
function absorbOrphans(mask, seen, W, H, box, r) {
  const limit = Math.max(32, 3 * r * r), [bx0, by0, bx1, by1] = box;
  const near = chamfer(mask, W, H), seenMark = new Uint8Array(W * H), stack = [], comp = [];
  for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) {
    const s0 = y * W + x;
    if (mask[s0] || !seen[s0] || seenMark[s0] || near[s0] > 1.5) continue;
    stack.length = 0; comp.length = 0; stack.push(s0); seenMark[s0] = 1;
    let ok = true;
    while (stack.length) {
      const i = stack.pop(), cx = i % W, cy = (i - cx) / W; comp.push(i);
      if (comp.length > limit || near[i] > r) { ok = false; }
      if (!ok) continue; // 더 볼 필요 없지만 표시는 남겨서 다시 돌지 않게 해요
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = cx + dx, yy = cy + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const j = yy * W + xx; if (mask[j] || !seen[j] || seenMark[j]) continue;
        seenMark[j] = 1; stack.push(j);
      }
    }
    if (ok) for (const i of comp) mask[i] = 1;
  }
}

export function snapShape(A, poly, { grow = 3 } = {}) {
  const { W, H, seen, lab, nLab, sizes, blended, dlab, nDark, dsizes, line } = A;
  const P = polygonMask([poly], W, H, 0);
  let px0 = W, py0 = H, px1 = 0, py1 = 0, opaque = 0;
  const inL = new Int32Array(nLab + 1), inD = new Int32Array(nDark + 1);
  const edL = new Int32Array(nLab + 1), edD = new Int32Array(nDark + 1);
  let edge = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; if (!P[i]) continue;
    if (x < px0) px0 = x; if (x >= px1) px1 = x + 1; if (y < py0) py0 = y; if (y >= py1) py1 = y + 1;
    if (seen[i]) opaque++;
    if (lab[i]) inL[lab[i]]++; else if (dlab[i]) inD[dlab[i]]++;
    // 다각형 둘레 픽셀: 어떤 색 면이 다각형을 바깥에서 감싸는지 봐요
    if (x === 0 || y === 0 || x === W - 1 || y === H - 1 || !P[i - 1] || !P[i + 1] || !P[i - W] || !P[i + W]) {
      edge++;
      if (lab[i]) edL[lab[i]]++; else if (dlab[i]) edD[dlab[i]]++;
    }
  }
  const empty = { mask: new Uint8Array(W * H), box: [0, 0, 0, 0], count: 0, mode: 'snap' };
  if (!opaque) return empty;
  const whole = new Uint8Array(nLab + 1), cut = new Uint8Array(nLab + 1);
  const dwhole = new Uint8Array(nDark + 1), dcut = new Uint8Array(nDark + 1);
  let anyWhole = false, anyCut = false;
  const cuttable = (inside, onEdge) => inside >= opaque * CUT_SHARE && onEdge <= edge * EDGE_SHARE;
  // 먼저 통째로 들어올 색 면을 고르고, 그 넓이를 재요
  // 3/4 넘게 들어오면 통째로, 절반~3/4이면 다각형 경계에서 잘라서(소매처럼 몸통과 이어진 색 면)
  let wholeIn = 0;
  for (let l = 1; l <= nLab; l++) {
    if (!inL[l] || blended[l]) continue; // 다른 색에 번진 조각(볼터치)은 혼자서는 넣지 않아요
    if (inL[l] >= sizes[l] * WHOLE_FRAC) { whole[l] = 1; anyWhole = true; wholeIn += inL[l]; }
    else if (inL[l] >= sizes[l] * HALF_FRAC) { cut[l] = 1; anyCut = true; }
  }
  for (let d = 1; d <= nDark; d++) if (inD[d] && inD[d] >= dsizes[d] * WHOLE_FRAC) { dwhole[d] = 1; anyWhole = true; wholeIn += inD[d]; }
  // 절반이 안 들어온 색 면은, 다각형 안에서 큰 몫을 차지할 때만 다각형 경계에서 잘라 넣어요(몸과 선 없이 이어진 손).
  // 다각형 안에 이미 통째로 고른 부위(선으로 둘러싸인 팔)가 있으면, 팔을 감싸다 걸린 몸은 넣지 않아요.
  const own = wholeIn >= opaque * OWN_SHARE;
  if (!own) {
    for (let l = 1; l <= nLab; l++) if (inL[l] && !whole[l] && !cut[l] && cuttable(inL[l], edL[l])) { cut[l] = 1; anyCut = true; }
    // 어두운 선으로만 그린 부위(꼬불이 털 같은 것)도 같은 규칙으로
    for (let d = 1; d <= nDark; d++) if (inD[d] && !dwhole[d] && cuttable(inD[d], edD[d])) { dcut[d] = 1; anyCut = true; }
  }
  // 외곽선이 살짝 열린 부위(몸 위에 그린 주먹): 틈을 메워 나눈 조각이 다각형 안에 3/4 넘게 들어오면 넣어요
  const { lab2, nLab2, sizes2, gap } = A, in2 = new Int32Array(nLab2 + 1), sub = new Uint8Array(nLab2 + 1);
  const parent = new Int32Array(nLab2 + 1);
  for (let y = py0; y < py1; y++) for (let x = px0; x < px1; x++) {
    const i = y * W + x; if (!P[i] || !lab2[i]) continue;
    in2[lab2[i]]++; if (lab[i]) parent[lab2[i]] = lab[i];
  }
  let anySub = false;
  for (let q = 1; q <= nLab2; q++) {
    const pl = parent[q];
    if (!in2[q] || !pl || whole[pl] || cut[pl] || blended[pl] || sizes2[q] < TINY * 4) continue;
    if (in2[q] >= sizes2[q] * WHOLE_FRAC) { sub[q] = 1; anySub = true; }
  }

  // 통째로 넣는 색 면은 다각형 밖으로 나갈 수 있으니 작업 상자를 넓혀요.
  const r = Math.max(2, Math.round(line) + 1);
  let x0 = px0, y0 = py0, x1 = px1, y1 = py1;
  const selW = new Uint8Array(W * H), selC = new Uint8Array(W * H);
  if (anyWhole || anyCut || anySub) for (let i = 0; i < W * H; i++) {
    const l = lab[i], d = dlab[i];
    if ((l && whole[l]) || (d && dwhole[d])) { selW[i] = 1; } else if (P[i] && ((l && cut[l]) || (d && dcut[d]))) { selC[i] = 1; }
    else if (anySub && lab2[i] && sub[lab2[i]]) { selC[i] = 1; } else continue;
    const x = i % W, y = (i - x) / W;
    if (x < x0) x0 = x; if (x >= x1) x1 = x + 1; if (y < y0) y0 = y; if (y >= y1) y1 = y + 1;
  }
  const pad = r + 2, box = [Math.max(0, x0 - pad), Math.max(0, y0 - pad), Math.min(W, x1 + pad), Math.min(H, y1 + pad)];
  // 선(그리고 선과 색 사이의 흐린 픽셀)만 밟고 넓혀요. 다른 색 면은 밟지 않아요.
  const free = (j) => A.free[j] === 1;
  growWithin(selW, free, W, H, r, box);
  // 틈을 메우느라 깎였던 테두리를 되살려요(다각형 안에서만)
  if (anySub) growWithin(selC, (j) => P[j] && lab[j] && !whole[lab[j]], W, H, gap + 1, box);
  growWithin(selC, (j) => P[j] && free(j), W, H, r, box);
  // 붓 끝이나 꼬리 끝처럼 선보다 두꺼운 검은 부분: 다각형 안에서, 다른 색 면과 떨어진 어두운 픽셀은 끝까지 따라가요
  const other = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) { const l = lab[i]; if (l && !selW[i] && !selC[i]) other[i] = 1; }
  const far = chamfer(other, W, H), sel = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (selW[i] || selC[i]) sel[i] = 1;
  growWithin(sel, (j) => P[j] && A.dark[j] && far[j] > r, W, H, W + H, box);
  const mask = new Uint8Array(W * H);
  let count = 0;
  for (let y = box[1]; y < box[3]; y++) for (let x = box[0]; x < box[2]; x++) {
    const i = y * W + x; if (sel[i]) mask[i] = 1;
  }
  fillHoles(mask, W, H, box, Math.max(64, Math.round(W * H / 500)));
  for (let y = box[1]; y < box[3]; y++) for (let x = box[0]; x < box[2]; x++) { const i = y * W + x; if (mask[i] && !seen[i]) mask[i] = 0; }
  absorbOrphans(mask, seen, W, H, box, r);
  let bx0 = W, by0 = H, bx1 = 0, by1 = 0;
  for (let y = box[1]; y < box[3]; y++) for (let x = box[0]; x < box[2]; x++) {
    const i = y * W + x;
    if (!mask[i]) continue;
    count++; if (x < bx0) bx0 = x; if (x >= bx1) bx1 = x + 1; if (y < by0) by0 = y; if (y >= by1) by1 = y + 1;
  }
  // 맞출 근거가 너무 적으면(외곽선이 없는 그림, 투명한 곳만 고른 경우) 다각형 그대로
  if (count < opaque * 0.15) return polygonCut(A, poly, grow);
  return { mask, box: [bx0, by0, bx1, by1], count, mode: 'snap' };
}

/** 예전 방식: 다각형을 grow 픽셀 넓혀 그대로 자릅니다. */
export function polygonCut(A, poly, grow = 3) {
  const { W, H, seen } = A, mask = polygonMask([poly], W, H, grow);
  let bx0 = W, by0 = H, bx1 = 0, by1 = 0, count = 0;
  for (let i = 0; i < W * H; i++) {
    if (!mask[i]) continue;
    if (!seen[i]) { mask[i] = 0; continue; }
    const x = i % W, y = (i - x) / W; count++;
    if (x < bx0) bx0 = x; if (x >= bx1) bx1 = x + 1; if (y < by0) by0 = y; if (y >= by1) by1 = y + 1;
  }
  return { mask, box: count ? [bx0, by0, bx1, by1] : [0, 0, 0, 0], count, mode: 'polygon' };
}

/**
 * 레이어의 자르기 방식에 따라 마스크를 만듭니다.
 * L.cut === 'polygon'이면 다각형 그대로(1픽셀 여유). 외곽선이 크게 열려 몸과 이어진 부위에 써요.
 * 그 밖에는 외곽선 맞춤(기본).
 */
export const CUT_MODES = ['snap', 'polygon'];
export function cutShape(A, L, poly) {
  if (L && L.cut === 'polygon') return polygonCut(A, poly, 1);
  const cut = snapShape(A, poly, { grow: 3 });
  if (cut.mode !== 'snap') return cut;
  dropSlivers(A, cut);
  // 몸 앞에 있는 부위는 몸과 맞닿은 선까지 가져가고(몸에 선이 남아 떠 보이지 않게),
  // 몸 뒤에 있는 부위는 그 선을 몸에 남겨요(부위가 움직여도 몸 테두리가 그대로 있게)
  return !L || L.z !== 'back' ? takeOwnLines(A, cut, poly) : giveLinesBack(A, cut, L.pivot);
}

/** 마스크의 바깥선을 점 목록으로(화면에 실제로 잘린 모양을 보여 줄 때). 픽셀 가장자리를 따라갑니다. */
export function maskOutline(mask, W, H, box) {
  const [x0, y0, x1, y1] = box, segs = [];
  const at = (x, y) => x >= x0 && y >= y0 && x < x1 && y < y1 && mask[y * W + x];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (at(x, y) !== at(x, y - 1)) segs.push([x, y, x + 1, y]);
    if (at(x, y) !== at(x - 1, y)) segs.push([x, y, x, y + 1]);
  }
  return segs;
}

/* ---------- 떼어 낸 자리 메우기 (외곽선까지 닫기) ---------- */

const erode = (m, W, H, r) => invert(dilate(invert(m), W, H, r));
/** S가 아닌 곳 중 그림 가장자리에서 닿는 곳(바깥)을 1로. */
function outsideOf(S, W, H) {
  const out = new Uint8Array(W * H), st = [];
  const push = (i) => { if (!S[i] && !out[i]) { out[i] = 1; st.push(i); } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (st.length) {
    const i = st.pop(), x = i % W, y = (i - x) / W;
    if (x > 0) push(i - 1); if (x < W - 1) push(i + 1); if (y > 0) push(i - W); if (y < H - 1) push(i + W);
  }
  return out;
}

/* ---------- 거리 계산 (정확한 유클리드 거리, 가장 가까운 점까지) ---------- */

const BIG = 1e20;
// 1차원 제곱 거리 변환 (Felzenszwalb & Huttenlocher). f: 입력, 결과는 d와 가장 가까운 자리 at.
function edt1(f, n, d, at, v, z) {
  let k = 0; v[0] = 0; z[0] = -BIG; z[1] = BIG;
  for (let q = 1; q < n; q++) {
    if (f[q] >= BIG) continue;
    if (f[v[k]] >= BIG) { v[k] = q; continue; }
    let s;
    for (;;) { s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); if (s <= z[k] && k > 0) k--; else break; }
    if (s <= z[k]) { v[k] = q; z[k + 1] = BIG; continue; }
    k++; v[k] = q; z[k] = s; z[k + 1] = BIG;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; const r = v[k]; d[q] = f[r] >= BIG ? BIG : (q - r) * (q - r) + f[r]; at[q] = r; }
}
/** mask가 1인 곳까지의 거리(픽셀)와, 가장 가까운 그 픽셀의 번호. */
export function nearest(mask, W, H) {
  const n = W * H, g = new Float64Array(n), gy = new Int32Array(n), m = Math.max(W, H);
  const f = new Float64Array(m), d = new Float64Array(m), at = new Int32Array(m), v = new Int32Array(m), z = new Float64Array(m + 1);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = mask[y * W + x] ? 0 : BIG;
    edt1(f, H, d, at, v, z);
    for (let y = 0; y < H; y++) { g[y * W + x] = d[y]; gy[y * W + x] = at[y]; }
  }
  const dist = new Float32Array(n), near = new Int32Array(n);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) f[x] = g[y * W + x];
    edt1(f, W, d, at, v, z);
    for (let x = 0; x < W; x++) {
      const i = y * W + x, cx = at[x];
      dist[i] = d[x] >= BIG ? Infinity : Math.sqrt(d[x]);
      near[i] = d[x] >= BIG ? -1 : gy[y * W + cx] * W + cx;
    }
  }
  return { dist, near };
}
const distTo = (mask, W, H) => nearest(mask, W, H).dist;

/** 가중치가 있는 상자 흐림(적분 영상). 값이 있는 곳(w>0)만 평균해요. */
function boxBlur(vals, wts, W, H, r, ch) {
  const n = W * H, out = new Float32Array(n * ch), I = new Float64Array((W + 1) * (H + 1) * (ch + 1));
  const S = ch + 1;
  for (let y = 0; y < H; y++) {
    const row = new Float64Array(S);
    for (let x = 0; x < W; x++) {
      const i = y * W + x, w = wts[i];
      for (let c = 0; c < ch; c++) row[c] += vals[i * ch + c] * w;
      row[ch] += w;
      const o = ((y + 1) * (W + 1) + x + 1) * S, u = (y * (W + 1) + x + 1) * S;
      for (let c = 0; c < S; c++) I[o + c] = I[u + c] + row[c];
    }
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r), x1 = Math.min(W, x + r + 1), y1 = Math.min(H, y + r + 1);
    const a = (y0 * (W + 1) + x0) * S, b = (y0 * (W + 1) + x1) * S, c2 = (y1 * (W + 1) + x0) * S, d = (y1 * (W + 1) + x1) * S;
    const wsum = I[d + ch] - I[b + ch] - I[c2 + ch] + I[a + ch], i = y * W + x;
    for (let c = 0; c < ch; c++) out[i * ch + c] = wsum > 1e-9 ? (I[d + c] - I[b + c] - I[c2 + c] + I[a + c]) / wsum : vals[i * ch + c];
  }
  return out;
}

/** 선 색: 어떤 곳(near) 가까이에 있는 어두운 선 픽셀 색의 가운데값. 없으면 그림 전체 선 색. */
function lineColor(rgba, A, near) {
  const pick = (want) => {
    const rs = [], gs = [], bs = [];
    for (let i = 0; i < A.W * A.H; i++) if (A.dark[i] && rgba[i * 4 + 3] >= 250 && (!want || want[i])) { rs.push(rgba[i * 4]); gs.push(rgba[i * 4 + 1]); bs.push(rgba[i * 4 + 2]); }
    if (rs.length < 8) return null;
    const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
    return [med(rs), med(gs), med(bs)];
  };
  return pick(near) || pick(null) || [40, 40, 40];
}

/**
 * fill(1인 곳)의 색을 주변(seed가 1인 곳)의 가장 가까운 색으로 채운 뒤 살짝 흐려서, 납작한 색 면은 깨끗하게,
 * 붓 자국이 있는 그림은 자연스럽게 이어지게 해요. 결과는 [r,g,b] Float32Array(W*H*3).
 */
function fillColors(rgba, fill, seed, W, H, blur, near = nearest(seed, W, H).near) {
  const n = W * H, col = new Float32Array(n * 3), wt = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const j = fill[i] ? near[i] : seed[i] ? i : -1;
    if (j < 0) continue;
    col[i * 3] = rgba[j * 4]; col[i * 3 + 1] = rgba[j * 4 + 1]; col[i * 3 + 2] = rgba[j * 4 + 2]; wt[i] = 1;
  }
  if (blur > 0) {
    let c = col;
    for (let k = 0; k < 2; k++) c = boxBlur(c, wt, W, H, blur, 3);
    for (let i = 0; i < n; i++) if (fill[i]) { col[i * 3] = c[i * 3]; col[i * 3 + 1] = c[i * 3 + 1]; col[i * 3 + 2] = c[i * 3 + 2]; }
  }
  return col;
}

/** 색을 칠할 때 기준으로 쓸 몸 픽셀: 불투명하고, 선도 아니고, 선이나 잘린 곳 바로 옆도 아닌 곳. */
function seedMask(rgba, A, keep, cutAway, W, H) {
  const n = W * H, nearDark = dilate(A.dark, W, H, 1.5), nearCut = dilate(cutAway, W, H, 1.5), s = new Uint8Array(n);
  for (let i = 0; i < n; i++) s[i] = keep[i] && rgba[i * 4 + 3] >= 250 && !nearDark[i] && !nearCut[i] ? 1 : 0;
  return s;
}

/**
 * 떼어 낸 자리 옆에 남은 부스러기(선 굵기보다 작은 선 토막, 두 선 사이 좁은 틈)를 메울 곳에 더해요.
 * 그대로 두면 부위가 움직일 때 몸 가장자리에 점이나 흰 줄로 떠 보여요.
 */
function absorbScraps(rgba, region, W, H, A, behind) {
  const n = W * H, lw = Math.max(2, A.line), out = new Uint8Array(region), near = dilate(region, W, H, 1.5);
  // 몸 뒤 부위(꼬리 등) 바로 옆 조각은 그대로 둬요: 부위 뿌리와 이어지는 원래 몸 색이라 메우면 구멍이 나요
  const nearB = behind ? dilate(behind, W, H, 1.5) : new Uint8Array(n);
  // 떼어 간 선의 번짐(선과 색 면 사이 중간 밝기 픽셀)이 몸에 점선처럼 남지 않게 같이 메워요
  const took = new Uint8Array(n);
  for (let i = 0; i < n; i++) took[i] = region[i] && A.dark[i] ? 1 : 0;
  const halo = dilate(took, W, H, 1.5);
  for (let i = 0; i < n; i++) if (halo[i] && !region[i] && !A.dark[i] && !(behind && behind[i])) out[i] = 1;
  for (const wantDark of [1, 0]) {
    const m = new Uint8Array(n);
    for (let i = 0; i < n; i++) m[i] = !region[i] && !(behind && behind[i]) && rgba[i * 4 + 3] >= 128 && (A.dark[i] ? 1 : 0) === wantDark ? 1 : 0;
    const [lab, nc, sizes] = labelMask(m, W, H, true), touch = new Uint8Array(nc + 1), limit = wantDark ? lw * lw : lw * lw * 1.5;
    for (let i = 0; i < n; i++) if (lab[i] && near[i]) touch[lab[i]] = 1;
    for (let i = 0; i < n; i++) if (lab[i] && nearB[i]) touch[lab[i]] = 2;
    for (let i = 0; i < n; i++) { const l = lab[i]; if (l && touch[l] === 1 && sizes[l] < limit) out[i] = 1; }
  }
  // 떼어 낸 곳 가까이의 가느다란 밝은 띠(선 굵기보다 얇은 것)도 메울 곳에 넣어요: 열기(좁혔다 넓히기)로 찾아요
  const lit = new Uint8Array(n);
  for (let i = 0; i < n; i++) lit[i] = !out[i] && !(behind && behind[i]) && rgba[i * 4 + 3] >= 128 && !A.dark[i] ? 1 : 0;
  const r = Math.max(1.5, lw * 0.45), core = new Uint8Array(n), dIn = distTo(invert(lit), W, H);
  for (let i = 0; i < n; i++) core[i] = lit[i] && dIn[i] > r ? 1 : 0;
  const opened = dilate(core, W, H, r + 0.5), close = dilate(region, W, H, lw * 1.5);
  for (let i = 0; i < n; i++) if (lit[i] && !opened[i] && close[i] && !nearB[i]) out[i] = 1;
  return out;
}

/**
 * 지나갈 수 있는 곳(pass)만 따라 가장 가까운 씨앗을 찾아요(어두운 선을 넘지 않음).
 * 앞뒤로 훑기를 바뀌는 게 없을 때까지 되풀이해요. 닿지 못한 곳은 곧은 거리로 가장 가까운 씨앗을 써요.
 */
function pathNearest(seed, pass, W, H) {
  const n = W * H, d = new Float32Array(n).fill(Infinity), near = new Int32Array(n).fill(-1), R2 = Math.SQRT2;
  for (let i = 0; i < n; i++) if (seed[i]) { d[i] = 0; near[i] = i; }
  const fwd = [[-1, 0, 1], [0, -1, 1], [-1, -1, R2], [1, -1, R2]], bwd = [[1, 0, 1], [0, 1, 1], [1, 1, R2], [-1, 1, R2]];
  for (let it = 0; it < 12; it++) {
    let changed = false;
    for (const [dirs, start, step] of [[fwd, 0, 1], [bwd, n - 1, -1]]) {
      for (let i = start; i >= 0 && i < n; i += step) {
        if (!pass[i] || seed[i]) continue;
        const x = i % W, y = (i - x) / W;
        for (const [dx, dy, c] of dirs) {
          const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const j = yy * W + xx, v = d[j] + c;
          if (v < d[i]) { d[i] = v; near[i] = near[j]; changed = true; }
        }
      }
    }
    if (!changed) break;
  }
  let fallback = null;
  for (let i = 0; i < n; i++) if (near[i] < 0) { fallback = fallback || nearest(seed, W, H).near; near[i] = fallback[i]; }
  return near;
}

/**
 * 메울 곳의 각 픽셀이 어느 색 면(선으로 나뉜 밝은 덩어리)에서 색을 받는지 보고,
 * 색이 확 다른 두 면이 맞닿는 곳까지의 거리를 돌려줘요. 같은 색 면끼리는 선을 긋지 않아요.
 */
function splitLines(rgba, fill, seed, W, H, near) {
  const n = W * H, [lab, nl] = labelMask(seed, W, H);
  const sum = new Float64Array((nl + 1) * 3), cnt = new Float64Array(nl + 1);
  for (let i = 0; i < n; i++) { const l = lab[i]; if (!l) continue; cnt[l]++; for (let c = 0; c < 3; c++) sum[l * 3 + c] += rgba[i * 4 + c]; }
  const lb = new Int32Array(n);
  for (let i = 0; i < n; i++) lb[i] = fill[i] ? lab[near[i]] : lab[i];
  const differ = (a, b) => {
    let d = 0;
    for (let c = 0; c < 3; c++) d += Math.abs(sum[a * 3 + c] / cnt[a] - sum[b * 3 + c] / cnt[b]);
    return d > SPLIT_COLOR;
  };
  const edge = new Uint8Array(n);
  let any = false;
  for (let i = 0; i < n; i++) {
    if (!fill[i] || !lb[i]) continue;
    const x = i % W;
    for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
      if (j < 0 || j >= n || !lb[j] || lb[j] === lb[i] || !(fill[j] || seed[j])) continue;
      if (differ(lb[i], lb[j])) { edge[i] = 1; any = true; break; }
    }
  }
  return any ? distTo(edge, W, H) : new Float32Array(n).fill(Infinity);
}

/** 몸 선 j가 i 쪽으로 끝나는 게 아니라 옆으로 길게 이어지는지(i가 선 옆에 나란히 있는지) 봐요. */
function sideOfLine(line, i, j, W, H, reach) {
  const xi = i % W, yi = (i - xi) / W, xj = j % W, yj = (j - xj) / W;
  let dx = xi - xj, dy = yi - yj; const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
  for (const sgn of [1, -1]) {
    const x = Math.round(xj - dy * reach * sgn), y = Math.round(yj + dx * reach * sgn);
    if (x >= 0 && y >= 0 && x < W && y < H && line[y * W + x]) return true;
  }
  return false;
}

/**
 * 몸 뒤 부위가 있던 자리 중 몸 그림에서 비울 곳을 골라요.
 * 꼬리처럼 몸과 같은 색(면이든 선이든)으로 이어진 곳은, 잘린 자리에서 선 굵기만큼 원래 그림을 남겨(덧대기)
 * 부위가 돌아가도 몸에 빈틈이 생기지 않게 해요. 가만히 있을 때는 원래 그림과 똑같아요.
 */
export function behindClear(rgba, region, behind, W, H, A, base = null) {
  // base: 부위를 떼고 채운 몸 그림. 주면 채운 곳(앞 부위 자리)도 몸으로 봐서, 앞 부위와 맞닿은 뿌리에도 겹침을 남겨요
  const n = W * H, clear = new Uint8Array(n), lw = Math.max(2, (A && A.line) || 3), body = new Uint8Array(n), img = base || rgba;
  for (let i = 0; i < n; i++) body[i] = !behind[i] && (base || !region[i]) && img[i * 4 + 3] >= 128 ? 1 : 0;
  const { dist } = nearest(body, W, H), stub = lw * 2, rim = Math.max(2, lw * 0.35);
  // 색 비교는 같은 갈래끼리 해요: 선 픽셀은 가까운 몸 선과, 면 픽셀은 가까운 몸 면과 견줘요(선 옆 면이 지워져 구멍 나지 않게)
  // 채운 곳(base)은 새로 그린 외곽선이 있으니 실제 색 밝기로 선인지 봐요
  const luma = (i) => 0.3 * img[i * 4] + 0.59 * img[i * 4 + 1] + 0.11 * img[i * 4 + 2];
  const dk = (i) => (base && region[i] ? luma(i) < DARK_LUMA : !!(A && A.dark[i]));
  const lineB = new Uint8Array(n), faceB = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (body[i]) { if (dk(i)) lineB[i] = 1; else faceB[i] = 1; }
  const L = nearest(lineB, W, H), F = nearest(faceB, W, H);
  for (let i = 0; i < n; i++) {
    if (!behind[i] || region[i]) continue;
    clear[i] = 1;
    if (dist[i] > stub) continue;
    if (dist[i] <= rim) { clear[i] = 0; continue; } // 맞닿은 곳 바로 옆 몇 픽셀은 색과 상관없이 남겨 틈을 막아요
    const S = dk(i) ? L : F, j = S.near[i];
    if (j < 0 || S.dist[i] > stub) continue;
    // 선은 몸 선이 끝나는 곳에서 이어질 때만 길게 남겨요. 몸 선 옆을 나란히 달리는 부위 선은 선 굵기까지만(몸에 매달려 남지 않게)
    if (S === L && S.dist[i] > lw && sideOfLine(lineB, i, j, W, H, lw * 1.5)) continue;
    let d = 0;
    for (let c = 0; c < 3; c++) d += Math.abs(rgba[i * 4 + c] - img[j * 4 + c]);
    if (d <= SPLIT_COLOR) clear[i] = 0;
  }
  return clear;
}

/**
 * 부위를 떼어 낸 몸 그림을 만들어요.
 *  1) 남은 몸(keep)의 모양을 이어 붙여 떼어 낸 자리의 새 몸 테두리를 정해요.
 *     몸에 둘러싸인 곳은 채우고, 부위 크기에 맞춘 반지름으로 오목하게 파인 곳을 메워 어깨처럼 둥글게 닫아요.
 *  2) 채운 곳의 색은 가장 가까운 몸 색으로 칠해요(선 색이 번지지 않게, 납작한 색은 납작하게).
 *  3) 새 테두리를 따라 그림의 선 굵기와 색으로 매끄러운 외곽선을 그려요(가장자리는 부드럽게).
 * region: 떼어 낸 곳(1). A: analyze() 결과.
 */
export function fillHiddenSnap(rgba, region0, W, H, A, behind = null) {
  const n = W * H, o = new Uint8ClampedArray(rgba);
  let any = false;
  for (let i = 0; i < n; i++) if (region0[i]) { any = true; break; }
  if (!any) return o;
  if (!A || !A.line) return fillHiddenRGBA(rgba, region0, W, H);
  const lw = Math.max(2, A.line), region = absorbScraps(rgba, region0, W, H, A, behind), keep = new Uint8Array(n);
  for (let i = 0; i < n; i++) keep[i] = !region[i] && !(behind && behind[i]) && rgba[i * 4 + 3] >= 128 ? 1 : 0;

  // 1) 새 몸 모양 S: 남은 몸 + 몸에 둘러싸인 곳 + 오목하게 파인 곳(부위 덩어리마다 반지름을 따로)
  // 남은 몸에 맞닿은 곳은 선 굵기만큼 몸을 이어 붙여요. 그 띠 위에 새 외곽선을 그려서 몸 색이 깎이지 않게 해요.
  // 띠는 남은 몸의 색 면에서만 넓혀요. 이미 제 외곽선이 있는 가장자리에 선이 한 겹 더 생기지 않게요.
  // 띠를 선 굵기보다 1.5픽셀 넓게 잡아 새 선이 잘린 경계에서 살짝 떨어지게 해요(가만히 있을 때 부위 가장자리로 선이 비치지 않게).
  const keepLit = new Uint8Array(n);
  for (let i = 0; i < n; i++) keepLit[i] = keep[i] && !A.dark[i] ? 1 : 0;
  const S = new Uint8Array(keep), out = outsideOf(keep, W, H), band = dilate(keepLit, W, H, lw + 2);
  for (let i = 0; i < n; i++) if (region[i] && (!out[i] || band[i])) S[i] = 1;
  const [lab, nc] = labelMask(region, W, H, true), inReg = distTo(invert(region), W, H);
  const thick = new Float32Array(nc + 1), box = [];
  for (let c = 0; c <= nc; c++) box.push([W, H, -1, -1]);
  for (let i = 0; i < n; i++) {
    const l = lab[i]; if (!l) continue;
    if (inReg[i] > thick[l]) thick[l] = inReg[i];
    const x = i % W, y = (i - x) / W, b = box[l];
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
  }
  for (let l = 1; l <= nc; l++) {
    const rc = Math.min(48, Math.max(2 * lw, thick[l] * 1.1)), pad = Math.ceil(rc) + 2, b = box[l];
    const x0 = Math.max(0, b[0] - pad), y0 = Math.max(0, b[1] - pad), x1 = Math.min(W, b[2] + pad + 1), y1 = Math.min(H, b[3] + pad + 1);
    const w = x1 - x0, h = y1 - y0, k = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) k[y * w + x] = S[(y0 + y) * W + x0 + x];
    const dk = distTo(k, w, h), grown = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) grown[i] = dk[i] <= rc ? 0 : 1; // 넓힌 몸의 바깥
    const dg = distTo(grown, w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const gi = (y0 + y) * W + x0 + x;
      if (lab[gi] === l && dg[y * w + x] > rc) S[gi] = 1; // 닫기(넓혔다 좁히기) 결과
    }
  }
  // 새 테두리를 매끄럽게: 떼어 낸 곳 안에서만 흐렸다가 반으로 잘라요
  const sm = Math.max(1, Math.round(lw * 0.6)), sv = new Float32Array(n), one = new Float32Array(n).fill(1);
  for (let i = 0; i < n; i++) sv[i] = S[i];
  const sb = boxBlur(boxBlur(sv, one, W, H, sm, 1), one, W, H, sm, 1), zone = dilate(region, W, H, 1);
  for (let i = 0; i < n; i++) if (zone[i] && !keep[i]) S[i] = sb[i] >= 0.5 ? 1 : 0;
  // 가장자리를 부드럽게 할 값(0~1)
  const ab = boxBlur(sv.map((_, i) => S[i]), one, W, H, 1, 1);

  // 2) 색: 가장 가까운 몸 색
  const fill = new Uint8Array(n);
  for (let i = 0; i < n; i++) fill[i] = region[i] && S[i] ? 1 : 0;
  const seed = seedMask(rgba, A, keep, region, W, H);
  // 색은 선을 넘지 않고 닿는 가장 가까운 몸 색에서 가져와요(몸 선 바깥 빈자리가 몸 색으로 칠해지지 않게)
  const pass = new Uint8Array(n);
  for (let i = 0; i < n; i++) pass[i] = fill[i] || (keep[i] && !A.dark[i]) ? 1 : 0;
  const near = pathNearest(seed, pass, W, H);
  const col = fillColors(rgba, fill, seed, W, H, Math.max(1, Math.round(lw / 2)), near);

  // 3) 새 외곽선: S 안에서 S 밖(투명)까지의 거리가 선 굵기보다 가까운 곳
  const notS = invert(S), dOut = distTo(notS, W, H), lc = lineColor(rgba, A, dilate(region, W, H, lw * 3));
  // 3-1) 메운 곳 안에서 색이 다른 두 면(몸과 뒤의 구름, 몸과 배 무늬처럼 원래 선으로 나뉜 면)이 만나는 곳에도 선을 이어 그려요
  const dSplit = splitLines(rgba, fill, seed, W, H, near);
  for (let i = 0; i < n; i++) {
    if (!region[i]) continue;
    const a = Math.min(1, Math.max(0, (ab[i] - 0.5) * 2.2 + 0.5));
    if (!S[i] && a <= 0) { o[i * 4 + 3] = 0; continue; }
    const t = Math.min(1, Math.max(0, lw + 0.5 - dOut[i], lw / 2 + 0.5 - dSplit[i])); // 1이면 선
    for (let c = 0; c < 3; c++) o[i * 4 + c] = Math.round(col[i * 3 + c] * (1 - t) + lc[c] * t);
    o[i * 4 + 3] = Math.round(255 * (S[i] ? Math.max(a, 0.5) : a));
    if (!S[i]) for (let c = 0; c < 3; c++) o[i * 4 + c] = lc[c];
  }
  return o;
}

/**
 * 감은 눈 그림을 만들어요(AI 프레임이 없을 때 깜빡임에 써요). 눈 자리를 둘레의 피부색으로 덮고,
 * 그 위에 그림의 선 색으로 살짝 휜 감은 눈 선을 그려요. 크기를 줄여 납작하게 만드는 방식과 달리
 * 눈 뒤를 지어낼 필요가 없어 깨끗해요.
 * masks: 눈 하나마다의 마스크 목록. 돌려주는 값: { img:{width,height,data}, x, y } 또는 null
 */
export function closedEyes(rgba, masks, W, H, A) {
  const n = W * H, all = new Uint8Array(n);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (const m of masks) for (let i = 0; i < n; i++) if (m[i]) all[i] = 1;
  const lw = Math.max(2, (A && A.line) || 3), pad = Math.ceil(lw) + 3;
  // 눈 둘레의 옅은 번짐 픽셀까지 덮어요. 덮개 바로 바깥의 번짐 색이 덮개 색으로 들어오지 않게,
  // 피부색은 덮개에서 2픽셀 넘게 떨어진 곳에서만 가져와요.
  const cover = dilate(all, W, H, Math.max(2, Math.round(lw * 0.3)));
  for (let i = 0; i < n; i++) if (cover[i]) { const x = i % W, y = (i - x) / W; if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
  const dark = A ? A.dark : new Uint8Array(n);
  // 덮개 안은 완전히 덮고, 바깥으로 3픽셀 띠에서만 옅어지게 해요. 덮개 가장자리가 옅으면 눈의 선이 비쳐
  // 감은 눈 둘레에 가는 테두리가 남아요.
  const outer = dilate(cover, W, H, 3);
  const ring = dilate(cover, W, H, lw + 6), seed = new Uint8Array(n), nearDark = dilate(dark, W, H, 2.5);
  for (let i = 0; i < n; i++) seed[i] = ring[i] && !outer[i] && rgba[i * 4 + 3] >= 250 && !nearDark[i] ? 1 : 0;
  const col = fillColors(rgba, outer, seed, W, H, Math.max(2, Math.round(lw)));
  const dOut = distTo(cover, W, H);
  const w = x1 - x0 + 1, h = y1 - y0 + 1, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y0 + y) * W + x0 + x, j = (y * w + x) * 4;
    if (!outer[i]) continue;
    data[j] = col[i * 3]; data[j + 1] = col[i * 3 + 1]; data[j + 2] = col[i * 3 + 2];
    data[j + 3] = cover[i] ? 255 : Math.round(255 * Math.max(0, 1 - dOut[i] / 3.5)); // 바깥 띠만 부드럽게
  }
  // 눈마다 감은 눈 선: 눈 아래쪽 2/3 높이에서 아래로 살짝 휜 곡선
  for (const m of masks) {
    let ex0 = W, ey0 = H, ex1 = -1, ey1 = -1, dr = 0, dg = 0, db = 0, dn = 0;
    for (let i = 0; i < n; i++) if (m[i]) {
      const x = i % W, y = (i - x) / W;
      if (x < ex0) ex0 = x; if (y < ey0) ey0 = y; if (x > ex1) ex1 = x; if (y > ey1) ey1 = y;
      if (dark[i]) { dr += rgba[i * 4]; dg += rgba[i * 4 + 1]; db += rgba[i * 4 + 2]; dn++; }
    }
    if (ex1 < 0) continue;
    const lc = dn ? [dr / dn, dg / dn, db / dn] : lineColor(rgba, A || { dark, W, H }, null);
    const ew = ex1 - ex0 + 1, eh = ey1 - ey0 + 1, cx = (ex0 + ex1) / 2, half = ew * 0.5;
    const yc = ey0 + eh * 0.58, sag = Math.min(eh * 0.25, ew * 0.22), th = Math.max(1.6, Math.min(lw * 0.85, eh * 0.3, ew * 0.3));
    const pts = [];
    for (let k = 0; k <= 40; k++) { const t = -1 + k / 20; pts.push([cx + t * half, yc + sag * (1 - t * t) - sag * 0.5]); }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const px = x0 + x + 0.5, py = y0 + y + 0.5;
      if (px < ex0 - th - 2 || px > ex1 + th + 3 || py < ey0 - th - 2 || py > ey1 + th + 3) continue;
      let best = Infinity;
      for (let k = 0; k < pts.length - 1; k++) {
        const [ax, ay] = pts[k], [bx, by] = pts[k + 1], vx = bx - ax, vy = by - ay;
        const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
        const dx = px - ax - t * vx, dy = py - ay - t * vy, d = dx * dx + dy * dy; if (d < best) best = d;
      }
      const a = Math.min(1, Math.max(0, th / 2 + 0.5 - Math.sqrt(best)));
      if (a <= 0) continue;
      const j = (y * w + x) * 4, base = data[j + 3] / 255, outA = a + base * (1 - a);
      for (let c = 0; c < 3; c++) data[j + c] = Math.round((lc[c] * a + data[j + c] * base * (1 - a)) / outA);
      data[j + 3] = Math.round(outA * 255);
    }
  }
  return { img: { width: w, height: h, data }, x: x0, y: y0 };
}

/**
 * 몸 앞에 있는 부위는 몸과 맞닿은 선도 부위의 것이에요(팔이 몸 위에 그려진 그림).
 * 고른 색 면에서 선 굵기 안에 있는 어두운 선 픽셀을 더 넣어, 부위가 움직일 때 몸에 그 선이 남지 않게 해요.
 */
/** 몸 뒤 부위: 몸의 색 면에서 선 굵기 안에 있는 어두운 선 픽셀은 몸 것이라 부위에서 빼요. */
export function giveLinesBack(A, cut, pivot = null) {
  const { W, H, dark } = A, m = cut.mask, lw = Math.max(2, A.line || 3);
  const F = backFaces(A, m, cut.box), { x0, y0, w, h, lab } = F, body = new Uint8Array(w * h);
  // 부위가 붙은 면(기준점 쪽)과 맞닿은 선만 몸에 남겨요. 다른 면(뒤에 있는 구름 같은 것)과의 선은 부위가 가져가요
  const at = attachLabel(F, pivot);
  for (let k = 0; k < w * h; k++) body[k] = lab[k] && (!at || lab[k] === at) ? 1 : 0;
  const d = distTo(body, w, h);
  let removed = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y0 + y) * W + x0 + x;
    if (m[i] && dark[i] && d[y * w + x] <= lw + 0.5) { m[i] = 0; removed++; }
  }
  cut.count -= removed;
  return cut;
}

/**
 * 부위 둘레의 색 면들을 나눠요(부위 밖, 보이는 곳, 선이 아닌 곳). 붓 그림의 작은 밝은 점(털 결, 반짝임)은 면으로 치지 않아요.
 */
function backFaces(A, m, box) {
  const { W, H, dark, seen } = A, lw = Math.max(2, A.line || 3), [bx0, by0, bx1, by1] = box;
  const pad = Math.ceil(lw * 2) + 2, x0 = Math.max(0, bx0 - pad), y0 = Math.max(0, by0 - pad), x1 = Math.min(W, bx1 + pad), y1 = Math.min(H, by1 + pad);
  const w = x1 - x0, h = y1 - y0, face = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y0 + y) * W + x0 + x; face[y * w + x] = !m[i] && seen[i] && !dark[i] ? 1 : 0; }
  const [lab, , sizes] = labelMask(face, w, h, true), big = Math.max(24, lw * lw);
  for (let k = 0; k < w * h; k++) if (lab[k] && sizes[lab[k]] < big) lab[k] = 0;
  return { x0, y0, w, h, lab };
}

/** 기준점(pivot)에서 가장 가까운 면의 번호. 기준점이 없으면 0(모든 면). */
function attachLabel(F, pivot) {
  if (!pivot) return 0;
  const { x0, y0, w, h, lab } = F, any = new Uint8Array(w * h);
  let has = false;
  for (let k = 0; k < w * h; k++) if (lab[k]) { any[k] = 1; has = true; }
  if (!has) return 0;
  const px = Math.min(w - 1, Math.max(0, Math.round(pivot[0]) - x0)), py = Math.min(h - 1, Math.max(0, Math.round(pivot[1]) - y0));
  const j = nearest(any, w, h).near[py * w + px];
  return j >= 0 ? lab[j] : 0;
}

/**
 * 몸 뒤 부위 자리 가운데, 부위가 붙은 면이 아닌 다른 면(부위 뒤에 있던 구름 같은 것) 쪽은 1로 표시해요.
 * 이곳은 비우지 않고 그 면을 이어 그려 메워요. 나머지(몸 쪽)는 비워서 움직이는 부위가 몸 뒤로 보이게 해요.
 */
export function backSplit(A, mask, box, pivot) {
  const { W, H } = A, out = new Uint8Array(W * H), F = backFaces(A, mask, box), { x0, y0, w, h, lab } = F;
  const at = attachLabel(F, pivot);
  if (!at) return out;
  const any = new Uint8Array(w * h);
  for (let k = 0; k < w * h; k++) if (lab[k]) any[k] = 1;
  const { near } = nearest(any, w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y0 + y) * W + x0 + x, j = near[y * w + x];
    if (mask[i] && j >= 0 && lab[j] !== at) out[i] = 1;
  }
  return out;
}

/**
 * 다각형 가장자리에 걸려 딸려 온 작은 밝은 조각(옆 그림의 그림자·틈 같은 것)을 부위에서 빼요.
 * 부위 바깥의 밝은 곳과 맞닿아 있고 선 굵기의 제곱보다 작은 조각만 빼요.
 * 눈 하이라이트처럼 부위 선에 둘러싸인 작은 조각은 그대로 둬요.
 */
export function dropSlivers(A, cut) {
  const { W, H, dark, seen } = A, m = cut.mask, lw = Math.max(2, A.line || 3), [bx0, by0, bx1, by1] = cut.box;
  const x0 = Math.max(0, bx0 - 1), y0 = Math.max(0, by0 - 1), x1 = Math.min(W, bx1 + 1), y1 = Math.min(H, by1 + 1), w = x1 - x0, h = y1 - y0;
  const lit = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y0 + y) * W + x0 + x; lit[y * w + x] = m[i] && !dark[i] ? 1 : 0; }
  const [lab, n, sizes] = labelMask(lit, w, h), small = Math.max(24, lw * lw), drop = new Uint8Array(n + 1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const l = lab[y * w + x]; if (!l || sizes[l] >= small || drop[l]) continue;
    const i = (y0 + y) * W + x0 + x;
    for (const j of [i - 1, i + 1, i - W, i + W]) if (j >= 0 && j < W * H && !m[j] && seen[j] && !dark[j]) { drop[l] = 1; break; }
  }
  let removed = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const l = lab[y * w + x]; if (l && drop[l]) { m[(y0 + y) * W + x0 + x] = 0; removed++; } }
  cut.count -= removed;
  return cut;
}

export function takeOwnLines(A, cut, poly) {
  const { W, H, dark } = A, m = cut.mask, lw = Math.max(2, A.line || 3), [bx0, by0, bx1, by1] = cut.box;
  const pad = Math.ceil(lw) + 2, x0 = Math.max(0, bx0 - pad), y0 = Math.max(0, by0 - pad), x1 = Math.min(W, bx1 + pad), y1 = Math.min(H, by1 + pad);
  const w = x1 - x0, h = y1 - y0, light = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y0 + y) * W + x0 + x; light[y * w + x] = m[i] && !dark[i] ? 1 : 0; }
  const d = distTo(light, w, h), near = polygonMask([poly], W, H, lw + 2);
  let added = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y0 + y) * W + x0 + x;
    if (!m[i] && dark[i] && near[i] && d[y * w + x] <= lw + 0.5) { m[i] = 1; added++; }
  }
  // 부위 테두리 밖으로 삐져나온 이웃 선 토막(부위에서 선 굵기보다 멀고, 잘린 선과 이어진 것)은 몸에 돌려줘요.
  // 머리 선 위에 얹힌 공처럼, 부위가 기울 때 양옆에 작은 뿔처럼 튀어나오지 않게 해요.
  const cand = new Uint8Array(w * h), outLine = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y0 + y) * W + x0 + x, k = y * w + x;
    if (m[i] && dark[i] && d[k] > lw + 1) cand[k] = 1;
    if (!m[i] && dark[i]) outLine[k] = 1;
  }
  const [lab, nc] = labelMask(cand, w, h, true), touch = new Uint8Array(nc + 1), nearOut = dilate(outLine, w, h, 1.5);
  for (let k = 0; k < w * h; k++) if (lab[k] && nearOut[k]) touch[lab[k]] = 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = y * w + x;
    if (lab[k] && touch[lab[k]]) { m[(y0 + y) * W + x0 + x] = 0; added--; }
  }
  // 선 한 픽셀은 그 선이 가르는 두 면의 것이에요. 선 픽셀마다 가장 가까운 면 둘(부위 면, 몸의 다른 면, 그림 바깥 가운데)을 보고,
  // 부위 면이 그 둘에 없으면(몸 테두리가 이어지던 토막) 몸에 남겨요. 팔이 돌 때 어깨 위로 갈고리처럼 딸려 나가지 않게 해요.
  const body = new Uint8Array(w * h), outside = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y0 + y) * W + x0 + x, k = y * w + x;
    body[k] = !m[i] && !dark[i] && A.seen[i] ? 1 : 0; outside[k] = A.seen[i] ? 0 : 1;
  }
  const dB = distTo(body, w, h), dO = distTo(outside, w, h), dP = distTo(light, w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y0 + y) * W + x0 + x, k = y * w + x;
    if (m[i] && dark[i] && dP[k] > Math.max(dB[k], dO[k]) + 1) { m[i] = 0; added--; }
  }
  if (added) {
    cut.count += added;
    cut.box = [Math.min(bx0, x0), Math.min(by0, y0), Math.max(bx1, x1), Math.max(by1, y1)];
  }
  return cut;
}
