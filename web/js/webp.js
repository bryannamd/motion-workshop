// 움직이는 WebP 만들기. 브라우저가 만든 한 장짜리 WebP들을 받아 ANIM/ANMF 묶음으로 엮습니다.
// 바이트만 다루므로 Node 테스트에서도 확인할 수 있어요.

export function riffChunks(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = [];
  if (u8.length < 12 || String.fromCharCode(...u8.subarray(0, 4)) !== 'RIFF' || String.fromCharCode(...u8.subarray(8, 12)) !== 'WEBP') {
    throw new Error('WebP 파일이 아니에요');
  }
  let o = 12;
  while (o + 8 <= u8.length) {
    const id = String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]), sz = v.getUint32(o + 4, true);
    if (o + 8 + sz > u8.length) throw new Error('WebP 조각 길이가 맞지 않아요');
    out.push({ id, data: u8.subarray(o + 8, o + 8 + sz) });
    o += 8 + sz + (sz & 1);
  }
  return out;
}

export function chunk(id, data) {
  const pad = data.length & 1, b = new Uint8Array(8 + data.length + pad), v = new DataView(b.buffer);
  for (let i = 0; i < 4; i++) b[i] = id.charCodeAt(i);
  v.setUint32(4, data.length, true); b.set(data, 8);
  return b;
}
const u24 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >> 8) & 255; b[o + 2] = (v >> 16) & 255; };
export const concat = (arrs) => { const n = arrs.reduce((a, b) => a + b.length, 0), o = new Uint8Array(n); let k = 0; for (const a of arrs) { o.set(a, k); k += a.length; } return o; };

/** 한 장짜리 WebP에서 그림 데이터 조각(ALPH, VP8, VP8L)만 골라냅니다. */
export const frameChunks = (buf) => riffChunks(buf).filter((x) => x.id === 'ALPH' || x.id === 'VP8 ' || x.id === 'VP8L');

/**
 * frames: frameChunks 결과의 목록. 모든 프레임은 같은 크기여야 합니다.
 * 반환: 움직이는 WebP 파일 바이트(Uint8Array).
 */
export function muxAnimatedWebp(frames, { width, height, durationMs, alpha = true, loops = 0 }) {
  if (!frames.length) throw new Error('프레임이 없어요');
  if (width < 1 || height < 1 || width > 16384 || height > 16384) throw new Error('크기가 맞지 않아요');
  // durationMs: 모든 장 같은 길이(숫자) 또는 장마다 길이(배열)
  const durAt = (i) => Math.max(1, Math.min(0xffffff, Math.round(Array.isArray(durationMs) ? durationMs[i] : durationMs)));
  const parts = [];
  const vp8x = new Uint8Array(10);
  vp8x[0] = 0x02 | (alpha ? 0x10 : 0); u24(vp8x, 4, width - 1); u24(vp8x, 7, height - 1);
  parts.push(chunk('VP8X', vp8x));
  const anim = new Uint8Array(6); anim[4] = loops & 255; anim[5] = (loops >> 8) & 255;
  parts.push(chunk('ANIM', anim));
  for (const [i, ch] of frames.entries()) {
    const hdr = new Uint8Array(16);
    u24(hdr, 6, width - 1); u24(hdr, 9, height - 1); u24(hdr, 12, durAt(i)); hdr[15] = 0x02; // 섞지 않고 덮어쓰기
    parts.push(chunk('ANMF', concat([hdr, ...ch.map((x) => chunk(x.id, x.data))])));
  }
  const body = concat(parts), out = new Uint8Array(12 + body.length), v = new DataView(out.buffer);
  out.set([82, 73, 70, 70], 0); v.setUint32(4, 4 + body.length, true); out.set([87, 69, 66, 80], 8); out.set(body, 12);
  return out;
}
