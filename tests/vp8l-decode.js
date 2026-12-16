// 테스트 전용 VP8L(무손실 WebP) 해독기. 우리 인코더가 쓰는 기능만 읽어요:
// subtract-green 변환, 색 캐시 없음, 접두 코드 묶음 하나, 거리 코드는 d+120 꼴.
// 다른 프로그램 없이도 우리가 만든 WebP가 원래 그림과 한 픽셀도 다르지 않은지 확인하려고 둡니다.
const ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

class Bits {
  constructor(b) { this.b = b; this.p = 0; }
  read(n) { let v = 0; for (let i = 0; i < n; i++, this.p++) { if ((this.p >> 3) >= this.b.length) throw new Error('데이터가 모자라요'); v |= ((this.b[this.p >> 3] >> (this.p & 7)) & 1) << i; } return v >>> 0; }
}

function makeDecoder(lens) {
  const used = lens.map((l, s) => [l, s]).filter(([l]) => l > 0);
  if (used.length === 0) throw new Error('빈 코드');
  if (used.length === 1) return () => used[0][1];
  const max = Math.max(...lens), count = new Array(max + 1).fill(0);
  for (const [l] of used) count[l]++;
  const next = new Array(max + 1).fill(0);
  for (let l = 1, code = 0; l <= max; l++) { code = (code + (l > 1 ? count[l - 1] : 0)) << (l > 1 ? 1 : 0); next[l] = code; }
  const table = new Map();
  for (let s = 0; s < lens.length; s++) if (lens[s]) table.set(`${lens[s]}:${next[lens[s]]++}`, s);
  return (br) => { let c = 0; for (let l = 1; l <= max; l++) { c = (c << 1) | br.read(1); const s = table.get(`${l}:${c}`); if (s !== undefined) return s; } throw new Error('잘못된 코드'); };
}

function readCode(br, size) {
  const lens = new Array(size).fill(0);
  if (br.read(1)) { // simple
    const n = br.read(1) + 1, s0 = br.read(br.read(1) ? 8 : 1); lens[s0] = 1;
    if (n === 2) lens[br.read(8)] = 1;
    if (n === 1) return () => s0;
    return makeDecoder(lens);
  }
  const ncl = br.read(4) + 4, cl = new Array(19).fill(0);
  for (let i = 0; i < ncl; i++) cl[ORDER[i]] = br.read(3);
  const clDec = makeDecoder(cl);
  let max = size;
  if (br.read(1)) { const nb = 2 + 2 * br.read(3); max = 2 + br.read(nb); }
  let s = 0, prev = 8;
  while (s < size) {
    if (max-- === 0) break;
    const c = clDec(br);
    if (c < 16) { lens[s++] = c; if (c) prev = c; }
    else if (c === 16) { for (let r = 3 + br.read(2); r > 0; r--) lens[s++] = prev; }
    else if (c === 17) s += 3 + br.read(3);
    else s += 11 + br.read(7);
  }
  return makeDecoder(lens);
}

const prefixValue = (br, p) => { if (p < 4) return p + 1; const e = (p - 2) >> 1; return ((2 + (p & 1)) << e) + br.read(e) + 1; };

/** VP8L 비트열(서명 0x2f부터)을 { width, height, data(RGBA) } 로. */
export function decodeVP8L(bytes) {
  if (bytes[0] !== 0x2f) throw new Error('VP8L 서명이 아니에요');
  const br = new Bits(bytes.subarray(1));
  const width = br.read(14) + 1, height = br.read(14) + 1; br.read(1); if (br.read(3) !== 0) throw new Error('버전');
  let subGreen = false;
  while (br.read(1)) { const t = br.read(2); if (t !== 2) throw new Error(`지원하지 않는 변환 ${t}`); subGreen = true; }
  if (br.read(1)) throw new Error('색 캐시는 쓰지 않아요');
  if (br.read(1)) throw new Error('메타 접두 코드는 쓰지 않아요');
  const G = readCode(br, 256 + 24), R = readCode(br, 256), B = readCode(br, 256), A = readCode(br, 256), D = readCode(br, 40);
  const n = width * height, argb = new Uint32Array(n);
  for (let i = 0; i < n;) {
    const g = G(br);
    if (g < 256) { const r = R(br), b = B(br), a = A(br); argb[i++] = ((a << 24) | (r << 16) | (g << 8) | b) >>> 0; continue; }
    const len = prefixValue(br, g - 256), dc = prefixValue(br, D(br));
    if (dc <= 120) throw new Error('평면 거리 코드는 쓰지 않아요');
    const d = dc - 120;
    for (let k = 0; k < len; k++, i++) argb[i] = argb[i - d];
  }
  const data = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const v = argb[i], a = v >>> 24, g = (v >> 8) & 255;
    let r = (v >> 16) & 255, b = v & 255;
    if (subGreen) { r = (r + g) & 255; b = (b + g) & 255; }
    data.set([r, g, b, a], i * 4);
  }
  return { width, height, data };
}

/** WebP 파일(RIFF)에서 VP8L 조각들을 꺼내요. 정지 그림과 움직이는 그림 모두. */
export function vp8lChunks(file) {
  const b = Buffer.from(file), out = [];
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') throw new Error('WebP가 아니에요');
  const walk = (start, end) => {
    for (let p = start; p + 8 <= end;) {
      const id = b.toString('latin1', p, p + 4), len = b.readUInt32LE(p + 4), body = b.subarray(p + 8, p + 8 + len);
      if (id === 'VP8L') out.push(new Uint8Array(body));
      if (id === 'ANMF') walk(p + 8 + 16, p + 8 + len);
      p += 8 + len + (len & 1);
    }
  };
  walk(12, b.length);
  return out;
}
