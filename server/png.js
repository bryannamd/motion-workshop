// 아주 작은 PNG 읽기/쓰기 (8비트, 인터레이스 없음). 연습용 생성기와 테스트가 씁니다.
import zlib from 'node:zlib';

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const crc32 = zlib.crc32 || ((buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; });

export function decodePNG(buf) {
  buf = Buffer.from(buf);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error('PNG가 아니에요');
  let o = 8, W = 0, H = 0, depth = 0, type = 0, interlace = 0; const idat = [];
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o), id = buf.toString('latin1', o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
    if (o + 12 + len > buf.length) throw new Error('PNG가 잘렸어요');
    if (id === 'IHDR') { if (len < 13) throw new Error('PNG 머리가 잘렸어요'); W = data.readUInt32BE(0); H = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (id === 'IDAT') idat.push(data);
    else if (id === 'IEND') break;
    o += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  if (!W || !H || depth !== 8 || !ch || interlace) throw new Error('지원하지 않는 PNG 형식이에요 (8비트 RGB/RGBA/회색만)');
  if (W * H > 4096 * 4096) throw new Error('그림이 너무 커요');
  const stride = W * ch, raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * H + 1024 }), out = new Uint8ClampedArray(W * H * 4);
  if (raw.length < (stride + 1) * H) throw new Error('PNG 데이터가 모자라요');
  let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  for (let y = 0; y < H; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      else if (f !== 0) throw new Error('PNG 필터가 이상해요');
      cur[x] = v & 255;
    }
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, s = x * ch;
      if (ch === 1) { out[i] = out[i + 1] = out[i + 2] = cur[s]; out[i + 3] = 255; }
      else if (ch === 2) { out[i] = out[i + 1] = out[i + 2] = cur[s]; out[i + 3] = cur[s + 1]; }
      else { out[i] = cur[s]; out[i + 1] = cur[s + 1]; out[i + 2] = cur[s + 2]; out[i + 3] = ch === 4 ? cur[s + 3] : 255; }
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
