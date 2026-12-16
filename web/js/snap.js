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
  return L && L.cut === 'polygon' ? polygonCut(A, poly, 1) : snapShape(A, poly, { grow: 3 });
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

/**
 * 부위를 떼어 낸 몸 그림. 색은 fillHiddenRGBA(주변 색 번지기)로 메우고, 모양은 이렇게 정해요.
 *  - 몸에 둘러싸인 자리(배 앞의 팔, 눈)는 몸 색으로 채워요.
 *  - 몸 밖으로 튀어나온 자리(날개, 든 팔)는 비워 두고, 몸과 맞닿은 곳에만 선 굵기만큼 몸을 이어 붙여
 *    그 가장자리에 그림의 외곽선 색으로 새 테두리를 그려요. 부위가 움직여도 몸의 외곽선이 끊겨 보이지 않아요.
 * A: analyze() 결과(선 굵기와 선 위치를 씀).
 */
export function fillHiddenSnap(rgba, region, W, H, A) {
  const o = fillHiddenRGBA(rgba, region, W, H), n = W * H;
  if (!A || !A.line) return o;
  const body = new Uint8Array(n);
  let any = false;
  for (let i = 0; i < n; i++) { if (region[i]) any = true; else if (rgba[i * 4 + 3] >= 128) body[i] = 1; }
  if (!any) return o;
  const lw = Math.max(2, Math.round(A.line * 0.9)), rc = Math.max(3, Math.round(A.line * 1.5));
  // 몸의 작은 틈을 닫고, 몸에 둘러싸인 곳을 찾아요
  const closed = erode(dilate(body, W, H, rc), W, H, rc), S = new Uint8Array(n);
  for (let i = 0; i < n; i++) S[i] = body[i] || closed[i] ? 1 : 0;
  const outside = outsideOf(S, W, H), band = dilate(body, W, H, lw + 1), F = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (region[i]) F[i] = !outside[i] || band[i] ? 1 : 0;
  // 새 테두리를 매끄럽게: 몸+채운 곳을 닫고 열어서 삐죽한 곳을 없애요
  const sm = Math.max(2, Math.round(lw / 2)), solid = new Uint8Array(n);
  for (let i = 0; i < n; i++) solid[i] = body[i] || F[i] ? 1 : 0;
  let t = erode(dilate(solid, W, H, sm), W, H, sm);
  t = dilate(erode(t, W, H, sm + 1), W, H, sm + 1);
  for (let i = 0; i < n; i++) if (region[i]) F[i] = t[i] ? 1 : 0;
  // 테두리 색: 떼어 낸 자리 가까이에 있는 그림의 선 색 평균
  const nearR = dilate(region, W, H, A.line * 2);
  let cr = 0, cg = 0, cb = 0, cn = 0;
  for (let i = 0; i < n; i++) if (nearR[i] && !region[i] && A.dark[i]) { cr += rgba[i * 4]; cg += rgba[i * 4 + 1]; cb += rgba[i * 4 + 2]; cn++; }
  const oc = cn ? [cr / cn, cg / cn, cb / cn] : null;
  const gone = new Uint8Array(n);
  for (let i = 0; i < n; i++) gone[i] = region[i] && !F[i] ? 1 : 0;
  const dT = chamfer(gone, W, H);
  for (let i = 0; i < n; i++) if (region[i]) {
    if (!F[i]) { o[i * 4 + 3] = 0; continue; }
    o[i * 4 + 3] = 255;
    if (oc && dT[i] <= lw) { o[i * 4] = oc[0]; o[i * 4 + 1] = oc[1]; o[i * 4 + 2] = oc[2]; }
  }
  return o;
}
