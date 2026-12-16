// 스프라이트 시트 배치와 설명 JSON. 앱에서 한 장짜리 그림을 잘라 쓰는 방식이에요.
export const MAX_SHEET_PIXELS = 4096 * 4096; // 휴대폰 브라우저(특히 iOS)도 만들 수 있는 크기

/** n장을 totalMs 동안 보여 줄 때 각 장의 길이(ms). 반올림 오차가 쌓이지 않게 나눠요 (24fps 2초 → 합이 정확히 2000). */
export function frameDurations(n, totalMs) {
  return [...Array(n)].map((_, i) => Math.round(((i + 1) * totalMs) / n) - Math.round((i * totalMs) / n));
}

export function sheetLayout(count, w, h, maxWidth = 4096) {
  const cols = Math.max(1, Math.min(count, Math.floor(maxWidth / w) || 1, Math.ceil(Math.sqrt(count))));
  const rows = Math.ceil(count / cols);
  if (cols * w * rows * h > MAX_SHEET_PIXELS) throw new Error('스프라이트 시트가 너무 커요. 크기를 줄이거나 fps를 낮춰 주세요');
  return { cols, rows, width: cols * w, height: rows * h, cells: [...Array(count)].map((_, i) => ({ x: (i % cols) * w, y: Math.floor(i / cols) * h, w, h })) };
}

export function sheetMeta({ name, image, layout, fps, loopSec }) {
  const durs = frameDurations(layout.cells.length, loopSec * 1000);
  return {
    app: 'motion-workshop', kind: 'spritesheet', version: 1,
    name, image, fps, loopSeconds: loopSec, frameCount: layout.cells.length,
    size: { w: layout.width, h: layout.height }, frameSize: { w: layout.cells[0]?.w || 0, h: layout.cells[0]?.h || 0 },
    columns: layout.cols, rows: layout.rows,
    frames: layout.cells.map((c, i) => ({ index: i, x: c.x, y: c.y, w: c.w, h: c.h, duration: durs[i] })),
  };
}

/** 내보낼 크기: target이 0이면 원래 크기, 아니면 긴 쪽을 target에 맞춥니다. */
export function outputSize(W, H, target) {
  if (!target) return { w: W, h: H, k: 1 };
  const k = target / Math.max(W, H);
  return { w: Math.max(1, Math.round(W * k)), h: Math.max(1, Math.round(H * k)), k };
}
