// 아주 작은 PNG 읽기/쓰기 (인터레이스 없는 PNG: 회색, RGB, 색 목록, 알파, 1~16비트). 연습용 생성기, 에이전트 도구, 테스트가 씁니다.
import zlib from 'node:zlib';

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const crc32 = zlib.crc32 || ((buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; });

export function decodePNG(buf) {
  buf = Buffer.from(buf);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error('PNG가 아니에요');
  let o = 8, W = 0, H = 0, depth = 0, type = 0, interlace = 0, plte = null, trns = null; const idat = [];
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o), id = buf.toString('latin1', o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
    if (o + 12 + len > buf.length) throw new Error('PNG가 잘렸어요');
    if (id === 'IHDR') { if (len < 13) throw new Error('PNG 머리가 잘렸어요'); W = data.readUInt32BE(0); H = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (id === 'PLTE') plte = data;
    else if (id === 'tRNS') trns = data;
    else if (id === 'IDAT') idat.push(data);
    else if (id === 'IEND') break;
    o += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const okDepth = type === 0 ? [1, 2, 4, 8, 16] : type === 3 ? [1, 2, 4, 8] : [8, 16];
  if (!W || !H || !ch || !okDepth.includes(depth) || interlace) throw new Error('지원하지 않는 PNG 형식이에요 (인터레이스 없는 PNG만)');
  if (type === 3 && !plte) throw new Error('PNG 색 목록이 없어요');
  if (W * H > 4096 * 4096) throw new Error('그림이 너무 커요');
  const bitsPP = ch * depth, stride = Math.ceil((W * bitsPP) / 8), bpp = Math.max(1, bitsPP >> 3);
  const raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * H + 1024 }), out = new Uint8ClampedArray(W * H * 4);
  if (raw.length < (stride + 1) * H) throw new Error('PNG 데이터가 모자라요');
  // 투명 색 하나(tRNS)를 쓰는 RGB/회색 그림
  const key = trns && type === 0 ? trns.readUInt16BE(0) : null;
  const keyRGB = trns && type === 2 && trns.length >= 6 ? [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)] : null;
  const maxV = (1 << Math.min(depth, 16)) - 1, to8 = (v) => (depth === 16 ? v >> 8 : depth === 8 ? v : Math.round((v * 255) / maxV));
  let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  for (let y = 0; y < H; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      else if (f !== 0) throw new Error('PNG 필터가 이상해요');
      cur[x] = v & 255;
    }
    const sample = (x, k) => { // x번째 픽셀의 k번째 값 (원래 비트 깊이 그대로)
      if (depth === 8) return cur[x * ch + k];
      if (depth === 16) { const i = (x * ch + k) * 2; return (cur[i] << 8) | cur[i + 1]; }
      const bit = (x * ch + k) * depth, byte = cur[bit >> 3], sh = 8 - depth - (bit & 7);
      return (byte >> sh) & maxV;
    };
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (type === 3) {
        const p = sample(x, 0); if (p * 3 + 2 >= plte.length) throw new Error('PNG 색 번호가 이상해요');
        out[i] = plte[p * 3]; out[i + 1] = plte[p * 3 + 1]; out[i + 2] = plte[p * 3 + 2]; out[i + 3] = trns && p < trns.length ? trns[p] : 255;
      } else if (type === 0 || type === 4) {
        const g = sample(x, 0); out[i] = out[i + 1] = out[i + 2] = to8(g);
        out[i + 3] = type === 4 ? to8(sample(x, 1)) : key !== null && g === key ? 0 : 255;
      } else {
        const r = sample(x, 0), g = sample(x, 1), b = sample(x, 2);
        out[i] = to8(r); out[i + 1] = to8(g); out[i + 2] = to8(b);
        out[i + 3] = type === 6 ? to8(sample(x, 3)) : keyRGB && r === keyRGB[0] && g === keyRGB[1] && b === keyRGB[2] ? 0 : 255;
      }
    }
    [prev, cur] = [cur, prev];
  }
  return { width: W, height: H, data: out };
}

function chunk(id, data) {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0); b.write(id, 4, 'latin1'); data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
  return b;
}

export function encodePNG({ width: W, height: H, data }) {
  const raw = Buffer.alloc((W * 4 + 1) * H);
  for (let y = 0; y < H; y++) { raw[y * (W * 4 + 1)] = 0; Buffer.from(data.buffer, data.byteOffset + y * W * 4, W * 4).copy(raw, y * (W * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export function parseDataUrl(s, types = ['image/png']) {
  const m = typeof s === 'string' && /^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=]+)$/.exec(s);
  if (!m || !types.includes(m[1])) throw new Error('그림 데이터 형식이 맞지 않아요');
  return { mime: m[1], buf: Buffer.from(m[2], 'base64') };
}
export const toDataUrl = (buf, mime = 'image/png') => `data:${mime};base64,${Buffer.from(buf).toString('base64')}`;
