// 테스트용 작은 그림 만들기
export function blank(W, H) { return new Uint8ClampedArray(W * H * 4); }
export function fillRect(img, W, x0, y0, x1, y1, [r, g, b, a = 255]) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const p = (y * W + x) * 4; img[p] = r; img[p + 1] = g; img[p + 2] = b; img[p + 3] = a; }
  return img;
}
export function rectMask(W, H, x0, y0, x1, y1) { const m = new Uint8Array(W * H); for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * W + x] = 1; return m; }
export const px = (img, W, x, y) => Array.from(img.slice((y * W + x) * 4, (y * W + x) * 4 + 4));
/** 초록 몸통(외곽선 있음)에 노란 점 두 개가 있는 캐릭터 비슷한 그림 */
export function character(W = 96, H = 96) {
  const img = blank(W, H);
  fillRect(img, W, 20, 20, 76, 80, [40, 30, 30]);
  fillRect(img, W, 23, 23, 73, 77, [140, 220, 138]);
  fillRect(img, W, 34, 36, 42, 44, [255, 210, 100]);
  fillRect(img, W, 54, 36, 62, 44, [255, 210, 100]);
  return img;
}
