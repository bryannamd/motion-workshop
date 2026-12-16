// 화면(캔버스) 없이 그림을 다루는 도우미. 모든 그림은 { width, height, data: Uint8ClampedArray(RGBA) } 모양이에요.
// 브라우저의 drawImage, 크기 바꾸기, 겹쳐 그리기를 Node에서 똑같이 하려고 만들었어요.

export const blank = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
export const clone = (img) => ({ width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) });

/** 6자리 색(#rrggbb)을 [r,g,b]로. 맞지 않으면 null. */
export function parseColor(s) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(s || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** 미리 곱한 알파(premultiplied) 실수 버퍼로 바꿉니다. 섞기와 크기 바꾸기를 정확하게 하려고요. */
export function toPremul(img) {
  const { data } = img, n = data.length, p = new Float32Array(n);
  for (let i = 0; i < n; i += 4) {
    const a = data[i + 3] / 255;
    p[i] = data[i] * a; p[i + 1] = data[i + 1] * a; p[i + 2] = data[i + 2] * a; p[i + 3] = data[i + 3];
  }
  return p;
}
export function fromPremul(p, width, height) {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < out.length; i += 4) {
    const a = p[i + 3];
    if (a <= 0.5) continue;
    const k = 255 / a;
    out[i] = p[i] * k + 0.5; out[i + 1] = p[i + 1] * k + 0.5; out[i + 2] = p[i + 2] * k + 0.5; out[i + 3] = a + 0.5;
  }
  return { width, height, data: out };
}

/**
 * 크기 바꾸기. 줄일 때는 면적 평균(계단 현상이 적어요), 늘릴 때는 양선형 보간.
 * sx, sy, sw, sh로 원본의 일부분(실수 좌표)만 잘라 늘이고 줄일 수 있어요.
 */
export function resize(img, w, h, { sx = 0, sy = 0, sw = img.width, sh = img.height } = {}) {
  const src = toPremul(img), W = img.width, H = img.height, out = new Float32Array(w * h * 4);
  const kx = sw / w, ky = sh / h;
  const px = (x, y, c) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : src[(y * W + x) * 4 + c]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (kx > 1 || ky > 1) {
        // 이 출력 픽셀이 덮는 원본 사각형의 면적 평균
        const x0 = sx + x * kx, x1 = x0 + kx, y0 = sy + y * ky, y1 = y0 + ky;
        let a0 = 0, a1 = 0, a2 = 0, a3 = 0, tw = 0;
        for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) {
          const wy = Math.min(y1, yy + 1) - Math.max(y0, yy); if (wy <= 0) continue;
          for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) {
            const wx = Math.min(x1, xx + 1) - Math.max(x0, xx); if (wx <= 0) continue;
            const wt = wx * wy; tw += wt;
            a0 += px(xx, yy, 0) * wt; a1 += px(xx, yy, 1) * wt; a2 += px(xx, yy, 2) * wt; a3 += px(xx, yy, 3) * wt;
          }
        }
        if (tw > 0) { out[o] = a0 / tw; out[o + 1] = a1 / tw; out[o + 2] = a2 / tw; out[o + 3] = a3 / tw; }
      } else {
        const fx = sx + (x + 0.5) * kx - 0.5, fy = sy + (y + 0.5) * ky - 0.5;
        sampleInto(src, W, H, fx, fy, out, o, true);
      }
    }
  }
  return fromPremul(out, w, h);
}

/** 미리 곱한 버퍼에서 (fx, fy) 위치를 양선형으로 읽어 out[o..o+3]에 넣습니다. clamp면 가장자리를 늘려 씁니다. */
function sampleInto(src, W, H, fx, fy, out, o, clamp) {
  let x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  let x1 = x0 + 1, y1 = y0 + 1;
  if (clamp) {
    x0 = Math.max(0, Math.min(W - 1, x0)); x1 = Math.max(0, Math.min(W - 1, x1));
    y0 = Math.max(0, Math.min(H - 1, y0)); y1 = Math.max(0, Math.min(H - 1, y1));
  }
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
  const inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
  for (let c = 0; c < 4; c++) {
    let v = 0;
    if (inb(x0, y0)) v += src[(y0 * W + x0) * 4 + c] * w00;
    if (inb(x1, y0)) v += src[(y0 * W + x1) * 4 + c] * w10;
    if (inb(x0, y1)) v += src[(y1 * W + x0) * 4 + c] * w01;
    if (inb(x1, y1)) v += src[(y1 * W + x1) * 4 + c] * w11;
    out[o + c] = v;
  }
}

/** [a,b,c,d,e,f] 행렬의 역행렬. 뒤집을 수 없으면 null. */
export function invertMatrix(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

/**
 * 캔버스의 setTransform(m) + drawImage(img, x, y)와 같은 일: 미리 곱한 대상 버퍼(dst)에 img를 겹쳐 그립니다(source-over).
 * img는 미리 곱한 버퍼(premul)와 크기를 함께 받아요. 같은 조각을 여러 번 그릴 때 다시 변환하지 않게요.
 */
export function drawTransformed(dst, DW, DH, piece, x, y, m) {
  const { premul: src, width: W, height: H } = piece, inv = invertMatrix(m);
  if (!inv) return;
  // 조각 네 모서리를 옮겨 그릴 범위를 구합니다
  const corners = [[x, y], [x + W, y], [x, y + H], [x + W, y + H]].map(([px, py]) => [m[0] * px + m[2] * py + m[4], m[1] * px + m[3] * py + m[5]]);
  const bx0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0])) - 1)), bx1 = Math.min(DW, Math.ceil(Math.max(...corners.map((c) => c[0])) + 1));
  const by0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1])) - 1)), by1 = Math.min(DH, Math.ceil(Math.max(...corners.map((c) => c[1])) + 1));
  const tmp = new Float32Array(4);
  for (let dy = by0; dy < by1; dy++) {
    for (let dx = bx0; dx < bx1; dx++) {
      const cx = dx + 0.5, cy = dy + 0.5;
      const ux = inv[0] * cx + inv[2] * cy + inv[4] - x - 0.5, uy = inv[1] * cx + inv[3] * cy + inv[5] - y - 0.5;
      if (ux < -1 || uy < -1 || ux > W || uy > H) continue;
      sampleInto(src, W, H, ux, uy, tmp, 0, false);
      const sa = tmp[3]; if (sa <= 0) continue;
      const o = (dy * DW + dx) * 4, k = 1 - sa / 255;
      dst[o] = tmp[0] + dst[o] * k; dst[o + 1] = tmp[1] + dst[o + 1] * k; dst[o + 2] = tmp[2] + dst[o + 2] * k; dst[o + 3] = sa + dst[o + 3] * k;
    }
  }
}

/** 조각을 그리기 좋게 준비합니다. */
export const asPiece = (img) => ({ width: img.width, height: img.height, premul: toPremul(img) });

/** img의 (x, y, w, h) 부분을 새 그림으로 잘라 냅니다. 바깥은 투명. */
export function crop(img, x, y, w, h) {
  const out = blank(w, h);
  for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
    const sx = x + xx, sy = y + yy; if (sx < 0 || sy < 0 || sx >= img.width || sy >= img.height) continue;
    const s = (sy * img.width + sx) * 4, d = (yy * w + xx) * 4;
    out.data[d] = img.data[s]; out.data[d + 1] = img.data[s + 1]; out.data[d + 2] = img.data[s + 2]; out.data[d + 3] = img.data[s + 3];
  }
  return out;
}

/** 단색 배경 위에 얹기(투명한 곳을 채움). */
export function flatten(img, rgb) {
  const out = clone(img), d = out.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    d[i] = d[i] * a + rgb[0] * (1 - a); d[i + 1] = d[i + 1] * a + rgb[1] * (1 - a); d[i + 2] = d[i + 2] * a + rgb[2] * (1 - a); d[i + 3] = 255;
  }
  return out;
}

/** 알파가 threshold보다 큰 픽셀의 사각형 [x0,y0,x1,y1]. 비었으면 null. */
export function alphaBBox(img, threshold = 8) {
  const { width: W, height: H, data } = img;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3] > threshold) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1];
}

/** 여러 그림을 가로로 이어 붙입니다(사이 간격 gap, 배경색 bg). 비교 그림을 만들 때 써요. */
export function hstack(imgs, { gap = 8, bg = [255, 255, 255] } = {}) {
  const H = Math.max(...imgs.map((i) => i.height)), W = imgs.reduce((a, i) => a + i.width, 0) + gap * (imgs.length - 1);
  const out = blank(W, H), d = out.data;
  for (let i = 0; i < d.length; i += 4) { d[i] = bg[0]; d[i + 1] = bg[1]; d[i + 2] = bg[2]; d[i + 3] = 255; }
  let ox = 0;
  for (const im of imgs) {
    const flat = flatten(im, bg);
    for (let y = 0; y < im.height; y++) for (let x = 0; x < im.width; x++) {
      const s = (y * im.width + x) * 4, t = (y * W + ox + x) * 4;
      d[t] = flat.data[s]; d[t + 1] = flat.data[s + 1]; d[t + 2] = flat.data[s + 2];
    }
    ox += im.width + gap;
  }
  return out;
}

/** 투명한 곳을 회색 바둑판으로 보여 줍니다(미리보기용). */
export function checker(img, size = 8) {
  const out = clone(img), d = out.data, W = img.width;
  for (let i = 0; i < d.length; i += 4) {
    const p = i / 4, x = p % W, y = (p - x) / W, c = ((Math.floor(x / size) + Math.floor(y / size)) & 1) ? 236 : 250, a = d[i + 3] / 255;
    d[i] = d[i] * a + c * (1 - a); d[i + 1] = d[i + 1] * a + c * (1 - a); d[i + 2] = d[i + 2] * a + c * (1 - a); d[i + 3] = 255;
  }
  return out;
}

/* ---------- 미리보기에 표시하기 (선, 점, 숫자) ---------- */

/** 불투명한 점 하나를 섞어 찍습니다. */
export function plot(img, x, y, rgb, alpha = 1) {
  x = Math.round(x); y = Math.round(y);
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const i = (y * img.width + x) * 4, d = img.data;
  d[i] = d[i] * (1 - alpha) + rgb[0] * alpha; d[i + 1] = d[i + 1] * (1 - alpha) + rgb[1] * alpha; d[i + 2] = d[i + 2] * (1 - alpha) + rgb[2] * alpha;
  d[i + 3] = Math.max(d[i + 3], 255 * alpha);
}

/** 두께 t의 선. */
export function line(img, x0, y0, x1, y1, rgb, t = 1, alpha = 1) {
  const len = Math.hypot(x1 - x0, y1 - y0), steps = Math.max(1, Math.ceil(len * 2)), r = Math.max(0, (t - 1) / 2);
  const seen = new Set();
  for (let s = 0; s <= steps; s++) {
    const x = x0 + ((x1 - x0) * s) / steps, y = y0 + ((y1 - y0) * s) / steps;
    for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) {
      if (dx * dx + dy * dy > r * r + 0.5) continue;
      const px = Math.round(x + dx), py = Math.round(y + dy), k = py * 100000 + px;
      if (seen.has(k)) continue; seen.add(k); plot(img, px, py, rgb, alpha);
    }
  }
}

export function disc(img, cx, cy, r, rgb, alpha = 1) {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
    if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) plot(img, x, y, rgb, alpha);
  }
}

// 3×5 숫자 글꼴. 좌표 눈금에 숫자를 적어 AI가 위치를 읽을 수 있게 해요.
const DIGITS = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001', '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111'];
export function text(img, x, y, str, rgb, scale = 2) {
  let cx = x;
  for (const ch of String(str)) {
    const g = DIGITS[+ch];
    if (g) for (let r = 0; r < 5; r++) for (let c = 0; c < 3; c++) if (g[r * 3 + c] === '1') {
      for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) plot(img, cx + c * scale + sx, y + r * scale + sy, rgb);
    }
    cx += 4 * scale;
  }
  return cx - x;
}

/** step 픽셀마다 옅은 눈금선과 좌표 숫자를 그립니다. */
export function grid(img, step = 50) {
  const { width: W, height: H } = img, col = [120, 140, 170], ink = [40, 60, 110];
  for (let x = step; x < W; x += step) line(img, x, 0, x, H - 1, col, 1, 0.35);
  for (let y = step; y < H; y += step) line(img, 0, y, W - 1, y, col, 1, 0.35);
  const fits = (v, n) => v + 2 + 8 * String(v).length <= n; // 가장자리에서 잘리는 숫자는 쓰지 않아요
  for (let x = step; x < W; x += step) if (fits(x, W)) { fillRect(img, x + 2, 2, 4 * 2 * String(x).length, 12, [255, 255, 255], 0.75); text(img, x + 2, 3, x, ink); }
  for (let y = step; y < H; y += step) if (fits(y, H)) { fillRect(img, 2, y + 2, 4 * 2 * String(y).length, 12, [255, 255, 255], 0.75); text(img, 2, y + 3, y, ink); }
}

export function fillRect(img, x, y, w, h, rgb, alpha = 1) {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) plot(img, xx, yy, rgb, alpha);
}
