// 부위를 떼어 낸 뒤 몸에 남는 빈자리를 메우는 계산 (AI 없이 동작하는 기본 방법).
// 색: push-pull 피라미드(정규화 합성곱). 어두운 외곽선은 가중치를 낮춰 번지지 않게 합니다.
// 투명도: 불투명한 곳까지의 거리와 투명한 곳까지의 거리를 비교해 정합니다.
// DOM 없이 Uint8ClampedArray만 다루므로 Node에서도 쓸 수 있습니다(서버의 연습용 생성기도 이걸 씁니다).

export function chamfer(src, W, H) {
  const n = W * H, d = new Float32Array(n), INF = 1e9, D = 1, G = Math.SQRT2;
  for (let i = 0; i < n; i++) d[i] = src[i] ? 0 : INF;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; let v = d[i]; if (!v) continue;
    if (x > 0) v = Math.min(v, d[i - 1] + D);
    if (y > 0) { v = Math.min(v, d[i - W] + D); if (x > 0) v = Math.min(v, d[i - W - 1] + G); if (x < W - 1) v = Math.min(v, d[i - W + 1] + G); }
    d[i] = v;
  }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const i = y * W + x; let v = d[i]; if (!v) continue;
    if (x < W - 1) v = Math.min(v, d[i + 1] + D);
    if (y < H - 1) { v = Math.min(v, d[i + W] + D); if (x > 0) v = Math.min(v, d[i + W - 1] + G); if (x < W - 1) v = Math.min(v, d[i + W + 1] + G); }
    d[i] = v;
  }
  return d;
}

export function pushPull(vals, C, w, W, H) {
  const lv = [];
  let P = new Float32Array(W * H * C), A = Float32Array.from(w);
  for (let i = 0; i < W * H; i++) for (let c = 0; c < C; c++) P[i * C + c] = vals[i * C + c] * w[i];
  let w0 = W, h0 = H; lv.push({ P, A, W: w0, H: h0 });
  while (w0 > 2 && h0 > 2) {
    const w2 = Math.ceil(w0 / 2), h2 = Math.ceil(h0 / 2), P2 = new Float32Array(w2 * h2 * C), A2 = new Float32Array(w2 * h2);
    const sp = new Float32Array(C);
    for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
      let sa = 0; sp.fill(0);
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const xx = x * 2 + dx, yy = y * 2 + dy; if (xx >= w0 || yy >= h0) continue;
        const j = yy * w0 + xx; sa += A[j]; for (let c = 0; c < C; c++) sp[c] += P[j * C + c];
      }
      const o = y * w2 + x, a = Math.min(sa, 1); A2[o] = a;
      if (sa > 0) for (let c = 0; c < C; c++) P2[o * C + c] = sp[c] / sa * a;
    }
    P = P2; A = A2; w0 = w2; h0 = h2; lv.push({ P, A, W: w0, H: h0 });
  }
  let { P: Pc, A: Ac, W: wc, H: hc } = lv[lv.length - 1];
  for (let l = lv.length - 2; l >= 0; l--) {
    const { P, A, W: wf, H: hf } = lv[l], Pn = new Float32Array(wf * hf * C), An = new Float32Array(wf * hf);
    for (let y = 0; y < hf; y++) for (let x = 0; x < wf; x++) {
      let gx = (x + 0.5) / 2 - 0.5, gy = (y + 0.5) / 2 - 0.5;
      gx = Math.max(0, Math.min(wc - 1, gx)); gy = Math.max(0, Math.min(hc - 1, gy));
      const x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(wc - 1, x0 + 1), y1 = Math.min(hc - 1, y0 + 1), fx = gx - x0, fy = gy - y0;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const i00 = y0 * wc + x0, i10 = y0 * wc + x1, i01 = y1 * wc + x0, i11 = y1 * wc + x1;
      const o = y * wf + x, a = A[o], k = 1 - a;
      An[o] = a + k * (Ac[i00] * w00 + Ac[i10] * w10 + Ac[i01] * w01 + Ac[i11] * w11);
      for (let c = 0; c < C; c++) Pn[o * C + c] = P[o * C + c] + k * (Pc[i00 * C + c] * w00 + Pc[i10 * C + c] * w10 + Pc[i01 * C + c] * w01 + Pc[i11 * C + c] * w11);
    }
    Pc = Pn; Ac = An; wc = wf; hc = hf;
  }
  const out = new Float32Array(W * H * C);
  for (let i = 0; i < W * H; i++) { const a = Math.max(Ac[i], 1e-6); for (let c = 0; c < C; c++) out[i * C + c] = Pc[i * C + c] / a; }
  return out;
}

/**
 * rgba: 원본 RGBA 바이트, region: 메울 자리(1) 표시. 새 RGBA 바이트를 돌려줍니다.
 * region 밖의 픽셀은 그대로 둡니다.
 */
export function fillHiddenRGBA(rgba, region, W, H) {
  const n = W * H, rgb = new Float32Array(n * 3), w = new Float32Array(n), opq = new Uint8Array(n), tr = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4] / 255, g = rgba[i * 4 + 1] / 255, b = rgba[i * 4 + 2] / 255, a = rgba[i * 4 + 3] / 255;
    rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
    if (region[i]) { w[i] = 0; } else {
      const l = 0.3 * r + 0.59 * g + 0.11 * b; w[i] = a * Math.pow(0.05 + l, 3);
      if (a >= 0.5) opq[i] = 1; else tr[i] = 1;
    }
  }
  const col = pushPull(rgb, 3, w, W, H), d1 = chamfer(opq, W, H), d2 = chamfer(tr, W, H);
  const o = new Uint8ClampedArray(rgba);
  for (let i = 0; i < n; i++) if (region[i]) {
    o[i * 4] = col[i * 3] * 255; o[i * 4 + 1] = col[i * 3 + 1] * 255; o[i * 4 + 2] = col[i * 3 + 2] * 255;
    o[i * 4 + 3] = d1[i] * 1.8 < d2[i] ? 255 : 0;
  }
  return o;
}

/** 다각형(점 목록) 안을 1로 채운 마스크. 짝-홀 규칙, 픽셀 가운데 기준. grow만큼 바깥으로 넓힙니다. */
export function polygonMask(polys, W, H, grow = 0) {
  const m = new Uint8Array(W * H);
  for (const pts of polys) {
    if (!pts || pts.length < 3) continue;
    let minY = Infinity, maxY = -Infinity;
    for (const [, y] of pts) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    for (let y = Math.max(0, Math.floor(minY)); y <= Math.min(H - 1, Math.ceil(maxY)); y++) {
      const cy = y + 0.5, xs = [];
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > cy) !== (yj > cy)) xs.push(xi + (cy - yi) / (yj - yi) * (xj - xi));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x <= Math.min(W - 1, Math.floor(xs[k + 1] - 0.5)); x++) m[y * W + x] = 1;
      }
    }
  }
  return grow > 0 ? dilate(m, W, H, grow) : m;
}

/** 마스크를 r 픽셀만큼 넓힙니다(거리 변환 사용). */
export function dilate(mask, W, H, r) {
  const d = chamfer(mask, W, H), o = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) o[i] = d[i] <= r ? 1 : 0;
  return o;
}

/**
 * mask 안에서만 cand를 쓰고 밖은 orig를 그대로 둡니다. 경계는 feather 픽셀만큼 부드럽게 섞어요.
 * AI가 그린 그림이 고른 부위 밖을 바꿨더라도 결과에는 들어가지 않습니다.
 */
export function compositeMasked(orig, cand, mask, W, H, feather = 2) {
  const n = W * H, out = new Uint8ClampedArray(orig), din = feather > 0 ? chamfer(invert(mask), W, H) : null;
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    const t = din ? Math.min(1, din[i] / (feather + 1)) : 1;
    for (let c = 0; c < 4; c++) out[i * 4 + c] = orig[i * 4 + c] * (1 - t) + cand[i * 4 + c] * t;
  }
  return out;
}

/** mask 안의 cand만 남기고 나머지는 투명하게. 프레임 그림을 만들 때 씁니다. */
export function cutMasked(cand, mask, W, H, feather = 2) {
  const n = W * H, out = new Uint8ClampedArray(n * 4), din = chamfer(invert(mask), W, H);
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    const t = feather > 0 ? Math.min(1, din[i] / (feather + 1)) : 1;
    out[i * 4] = cand[i * 4]; out[i * 4 + 1] = cand[i * 4 + 1]; out[i * 4 + 2] = cand[i * 4 + 2]; out[i * 4 + 3] = cand[i * 4 + 3] * t;
  }
  return out;
}

export function invert(mask) { const o = new Uint8Array(mask.length); for (let i = 0; i < mask.length; i++) o[i] = mask[i] ? 0 : 1; return o; }

/** 마스크가 차지하는 사각형 [x0,y0,x1,y1] (x1,y1은 포함하지 않음). 비었으면 null. */
export function maskBBox(mask, W, H) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (mask[y * W + x]) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1];
}

/**
 * 가장자리에서 이어진 흰 배경을 투명하게 지웁니다(제자리에서 바꿈). 지운 픽셀 수를 돌려줍니다.
 * 그림 안쪽의 흰색(눈의 하이라이트 등)은 가장자리와 이어져 있지 않으면 남아요.
 */
export function removeWhiteBackground(rgba, W, H, { level = 238, onlyIfOpaque = false } = {}) {
  if (onlyIfOpaque) for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 250) return 0;
  const near = (p) => rgba[p * 4 + 3] > 0 && rgba[p * 4] > level && rgba[p * 4 + 1] > level && rgba[p * 4 + 2] > level;
  const seen = new Uint8Array(W * H), q = [];
  for (let x = 0; x < W; x++) q.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) q.push(y * W, y * W + W - 1);
  let n = 0;
  while (q.length) {
    const p = q.pop(); if (seen[p]) continue; seen[p] = 1;
    if (rgba[p * 4 + 3] === 0) { // 이미 투명한 곳도 따라가며 이어진 흰 곳을 찾습니다
    } else if (!near(p)) continue;
    else { rgba[p * 4 + 3] = 0; n++; }
    const x = p % W, y = (p - x) / W;
    if (x > 0) q.push(p - 1); if (x < W - 1) q.push(p + 1); if (y > 0) q.push(p - W); if (y < H - 1) q.push(p + W);
  }
  return n;
}
