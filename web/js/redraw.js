// 부위 레이어를 따로 다시 그립니다.
// 잘라 낸 픽셀을 그대로 쓰면 이웃 선의 토막, 잘린 선 끝, 번진 가장자리까지 함께 딸려 와서 움직일 때 잡티가 돼요.
// 그래서 잘린 모양에서 "부위의 실루엣"만 깨끗하게 정리하고, 그 둘레에 부위 자신의 외곽선을 새로 그리고,
// 안쪽 색 면과 안쪽 무늬(주먹 주름 등)만 원래 그림에서 가져와 완성된 한 장으로 만들어요.
import { nearest } from './snap.js';

const dist = (mask, w, h) => nearest(mask, w, h).dist;

/** 바깥과 이어지지 않은 구멍을 메워요. */
function fillHoles(m, w, h) {
  const out = new Uint8Array(m), seen = new Uint8Array(w * h), st = [];
  for (let x = 0; x < w; x++) { st.push(x, (h - 1) * w + x); }
  for (let y = 0; y < h; y++) { st.push(y * w, y * w + w - 1); }
  while (st.length) {
    const i = st.pop();
    if (seen[i] || m[i]) continue;
    seen[i] = 1;
    const x = i % w, y = (i - x) / w;
    if (x > 0) st.push(i - 1); if (x < w - 1) st.push(i + 1); if (y > 0) st.push(i - w); if (y < h - 1) st.push(i + w);
  }
  for (let i = 0; i < w * h; i++) if (!m[i] && !seen[i]) out[i] = 1;
  return out;
}

/** 작은 조각을 버리고 큰 덩어리만 남겨요. */
function keepBig(m, w, h, minArea) {
  const lab = new Int32Array(w * h), sizes = [0], st = [];
  let n = 0;
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || lab[s]) continue;
    n++; sizes.push(0); st.push(s); lab[s] = n;
    while (st.length) {
      const i = st.pop(); sizes[n]++;
      const x = i % w, y = (i - x) / w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) if (j >= 0 && m[j] && !lab[j]) { lab[j] = n; st.push(j); }
    }
  }
  const big = Math.max(0, ...sizes), out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (lab[i] && (sizes[lab[i]] >= minArea || sizes[lab[i]] === big)) out[i] = 1;
  return out;
}

const median = (a) => { if (!a.length) return null; a.sort((p, q) => p - q); return a[a.length >> 1]; };

/**
 * 부위 하나를 다시 그려요.
 * rgba: 원래 그림, A: analyze 결과, mask: 잘라 낸 마스크(그림 전체 크기), box: [x0,y0,x1,y1]
 * smooth: 실루엣을 다듬는 세기(0이면 잘린 모양 그대로, 1이면 선 굵기의 0.6배보다 가는 삐침을 없애요)
 * seam: 'line'이면 몸과 맞닿은 이음새에도 선을 그리고, 'open'이면 그림 바깥과 맞닿은 가장자리에만 선을 그려요(몸 뒤에 숨는 이음새).
 *       'keep'이면 선을 새로 그리지 않고 원래 픽셀을 쓰되, 실루엣만 다듬고 가장자리를 부드럽게 해요.
 * 돌려주는 값: { img, x, y, shape } — shape는 그림 전체 크기의 실루엣(이 레이어가 덮는 곳)
 */
export function redrawPiece(rgba, A, mask, box, { smooth = 1, seam = 'line' } = {}) {
  const { W, H, dark, seen } = A, lw = Math.max(2, A.line || 3), pad = Math.ceil(lw) + 4;
  const x0 = Math.max(0, box[0] - pad), y0 = Math.max(0, box[1] - pad), x1 = Math.min(W, box[2] + pad), y1 = Math.min(H, box[3] + pad);
  const w = x1 - x0, h = y1 - y0, n = w * h, G = (k) => (y0 + ((k / w) | 0)) * W + x0 + (k % w);
  const M = new Uint8Array(n);
  for (let k = 0; k < n; k++) M[k] = mask[G(k)] ? 1 : 0;

  // 1. 실루엣: 구멍을 메우고, 선 굵기보다 가는 삐침(이웃 선 토막, 잘린 선 끝)을 열기(깎았다 다시 불리기)로 없애요
  let S = fillHoles(M, w, h);
  const r = smooth * lw * 0.6;
  if (r >= 1) {
    const dOut = dist(S.map((v) => 1 - v), w, h), core = new Uint8Array(n);
    for (let k = 0; k < n; k++) core[k] = dOut[k] > r ? 1 : 0;
    if (core.some((v) => v)) {
      const dCore = dist(core, w, h);
      for (let k = 0; k < n; k++) S[k] = S[k] && dCore[k] <= r + 0.5 ? 1 : 0;
    }
  }
  S = keepBig(S, w, h, 2 * lw * lw);

  // 2. 외곽선을 새로 그릴 곳: 실루엣 가장자리 가운데 원래 그림에 선이 있거나 그림 바깥과 맞닿은 곳.
  //    선 없이 면이 이어지던 곳(같은 색의 볼과 팔 사이)은 선을 그리지 않고 면을 이어요.
  const inv = S.map((v) => 1 - v), dIn = dist(inv, w, h), E = new Uint8Array(n);
  for (let k = 0; k < n; k++) E[k] = S[k] && dIn[k] <= 1 ? 1 : 0;
  const dk = new Uint8Array(n), out = new Uint8Array(n);
  for (let k = 0; k < n; k++) { const g = G(k); dk[k] = dark[g] ? 1 : 0; out[k] = seen[g] ? 0 : 1; }
  const dDark = dist(dk, w, h), dOutside = dist(out, w, h), lineEdge = new Uint8Array(n);
  for (let k = 0; k < n; k++) if (E[k]) lineEdge[k] = dDark[k] <= lw * 0.5 + 1.5 && (seam !== 'open' || dOutside[k] <= 3) ? 1 : 0;
  const toE = nearest(E, w, h);

  // 3. 색: 선 색은 이 부위 선의 가운데값, 면 색은 원래 면에서 가장 가까운 색
  const rs = [], gs = [], bs = [];
  for (let k = 0; k < n; k++) { const g = G(k); if (M[k] && dark[g] && rgba[g * 4 + 3] >= 250) { rs.push(rgba[g * 4]); gs.push(rgba[g * 4 + 1]); bs.push(rgba[g * 4 + 2]); } }
  const lineCol = rs.length >= 8 ? [median(rs), median(gs), median(bs)] : [40, 40, 40];
  const face = new Uint8Array(n);
  for (let k = 0; k < n; k++) { const g = G(k); face[k] = M[k] && !dark[g] && rgba[g * 4 + 3] >= 250 ? 1 : 0; }
  const toFace = nearest(face, w, h).near;

  // 4. 매끈한 가장자리: 실루엣 안팎 거리를 살짝 흐려 부호 있는 거리로 쓰고, 0에서 바깥 가장자리, 선 굵기에서 선과 면의 경계를
  //    반 픽셀 폭으로 부드럽게 섞어요(계단과 들쭉날쭉한 잘린 자리가 남지 않게).
  const dOutS = dist(S, w, h);
  let F = new Float32Array(n);
  for (let k = 0; k < n; k++) F[k] = S[k] ? dIn[k] - 0.5 : 0.5 - dOutS[k];
  for (let pass = 0; pass < 2; pass++) {
    const G2 = new Float32Array(n);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let sum = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy < 0 || xx < 0 || yy >= h || xx >= w) continue; sum += F[yy * w + xx]; c++; }
      G2[y * w + x] = sum / c;
    }
    F = G2;
  }
  const data = new Uint8ClampedArray(n * 4), shape = new Uint8Array(W * H);
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const faceAt = (k) => { const j = toFace[k]; if (j < 0) return lineCol; const g = G(j); return [rgba[g * 4], rgba[g * 4 + 1], rgba[g * 4 + 2]]; };
  const toS = nearest(S, w, h).near;
  for (let k = 0; k < n; k++) {
    const a = clamp01(F[k] + 0.5);
    if (a <= 0) continue;
    const g = G(k), s = S[k] ? k : toS[k], e = s >= 0 ? toE.near[s] : -1, isLineEdge = e >= 0 && lineEdge[e];
    if (S[k]) shape[g] = 1;
    // 면 색: 원래 면 픽셀은 그대로(안쪽 무늬도), 아니면 가장 가까운 면 색
    let fc;
    if (M[k] && rgba[g * 4 + 3] >= 250 && (!dark[g] || F[k] > lw + 1.5)) fc = [rgba[g * 4], rgba[g * 4 + 1], rgba[g * 4 + 2]];
    else fc = faceAt(k);
    if (seam === 'keep' && M[k]) { // 원래 픽셀을 그대로 쓰고 가장자리만 다듬어요
      for (let c = 0; c < 3; c++) data[k * 4 + c] = rgba[g * 4 + c];
      data[k * 4 + 3] = Math.round(Math.min(rgba[g * 4 + 3], 255 * a));
      continue;
    }
    const t = isLineEdge ? clamp01(F[k] - lw + 0.5) : 1; // 0이면 선, 1이면 면
    for (let c = 0; c < 3; c++) data[k * 4 + c] = Math.round(lineCol[c] * (1 - t) + fc[c] * t);
    data[k * 4 + 3] = Math.round(255 * a);
  }
  return { img: { width: w, height: h, data }, x: x0, y: y0, shape };
}
