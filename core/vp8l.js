// 무손실 WebP(VP8L) 만들기. 브라우저 없이 Node에서 움직이는 WebP를 만들 때 써요.
// 규격: https://developers.google.com/speed/webp/docs/webp_lossless_bitstream_specification
// 쓰는 기법: 초록 빼기 변환, 앞에서 나온 픽셀 되풀이(LZ77), 허프만 부호. 색 캐시와 예측 변환은 쓰지 않아요.

class BitWriter {
  constructor() { this.buf = new Uint8Array(1 << 16); this.len = 0; this.acc = 0; this.n = 0; }
  put(value, bits) { // 아래 비트부터 차례로
    while (bits > 0) {
      const take = Math.min(bits, 24 - this.n);
      this.acc |= (value & ((1 << take) - 1)) << this.n;
      this.n += take; value >>>= take; bits -= take;
      while (this.n >= 8) { this.byte(this.acc & 255); this.acc >>>= 8; this.n -= 8; }
    }
  }
  byte(b) {
    if (this.len === this.buf.length) { const nb = new Uint8Array(this.buf.length * 2); nb.set(this.buf); this.buf = nb; }
    this.buf[this.len++] = b;
  }
  finish() { if (this.n > 0) { this.byte(this.acc & 255); this.acc = 0; this.n = 0; } return this.buf.slice(0, this.len); }
}

/** 빈도로 길이 제한 허프만 부호 길이를 만듭니다. 쓰인 기호가 0~1개면 길이도 0~1개. */
export function codeLengths(freq, maxLen) {
  const n = freq.length, lens = new Uint8Array(n);
  const used = []; for (let i = 0; i < n; i++) if (freq[i] > 0) used.push(i);
  if (used.length === 0) return lens;
  if (used.length === 1) { lens[used[0]] = 1; return lens; }
  let f = used.map((i) => freq[i]);
  for (;;) {
    // 보통 허프만 트리 (작은 둘을 계속 합치기)
    const nodes = f.map((w, k) => ({ w, k, l: null, r: null }));
    let heap = nodes.slice().sort((a, b) => a.w - b.w || a.k - b.k);
    const queue = []; let qi = 0;
    const pop = () => {
      if (heap.length && (qi >= queue.length || heap[0].w <= queue[qi].w)) return heap.shift();
      return queue[qi++];
    };
    while (heap.length + queue.length - qi > 1) { const a = pop(), b = pop(); queue.push({ w: a.w + b.w, k: -1, l: a, r: b }); }
    const root = pop(), depth = new Array(f.length).fill(0);
    const stack = [[root, 0]];
    while (stack.length) {
      const [nd, d] = stack.pop();
      if (nd.k >= 0) depth[nd.k] = Math.max(1, d); else { stack.push([nd.l, d + 1], [nd.r, d + 1]); }
    }
    if (Math.max(...depth) <= maxLen) { used.forEach((s, j) => { lens[s] = depth[j]; }); return lens; }
    f = f.map((w) => Math.max(1, w >> 1)); // 너무 길면 빈도를 평평하게 하고 다시
  }
}

/** 부호 길이로 정식(canonical) 부호를 만들고, 쓰기 좋게 비트를 뒤집어 둡니다. */
export function canonicalCodes(lens) {
  const maxLen = Math.max(0, ...lens), blCount = new Array(maxLen + 1).fill(0);
  for (const l of lens) if (l) blCount[l]++;
  const next = new Array(maxLen + 2).fill(0); let code = 0;
  for (let b = 1; b <= maxLen; b++) { code = (code + blCount[b - 1]) << 1; next[b] = code; }
  const codes = new Uint32Array(lens.length);
  for (let s = 0; s < lens.length; s++) {
    const l = lens[s]; if (!l) continue;
    let c = next[l]++, r = 0;
    for (let i = 0; i < l; i++) { r = (r << 1) | (c & 1); c >>= 1; }
    codes[s] = r;
  }
  return codes;
}

const CL_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

/** 부호 하나를 비트열에 적고, 기호를 쓰는 함수를 돌려줍니다. */
function writeCode(bw, freq) {
  const used = []; for (let i = 0; i < freq.length; i++) if (freq[i] > 0) used.push(i);
  if (used.length <= 1 && (used[0] ?? 0) < 256) {
    // 간단 부호: 기호 하나(0비트로 읽혀요)
    const s = used[0] ?? 0;
    bw.put(1, 1); bw.put(0, 1);
    if (s < 2) { bw.put(0, 1); bw.put(s, 1); } else { bw.put(1, 1); bw.put(s, 8); }
    return () => {};
  }
  const lens = codeLengths(freq, 15);
  // 길이들을 되풀이 기호(16, 17, 18)로 줄여 적습니다
  const toks = []; let i = 0, prev = 8;
  while (i < lens.length) {
    const l = lens[i]; let run = 1;
    while (i + run < lens.length && lens[i + run] === l) run++;
    if (l === 0) {
      let r = run;
      while (r >= 11) { const k = Math.min(138, r); toks.push([18, k - 11, 7]); r -= k; }
      while (r >= 3) { const k = Math.min(10, r); toks.push([17, k - 3, 3]); r -= k; }
      while (r-- > 0) toks.push([0, 0, 0]);
    } else {
      let r = run;
      if (l !== prev) { toks.push([l, 0, 0]); r--; prev = l; }
      while (r >= 3) { const k = Math.min(6, r); toks.push([16, k - 3, 2]); r -= k; }
      while (r-- > 0) toks.push([l, 0, 0]);
    }
    i += run;
  }
  const clFreq = new Array(19).fill(0); for (const t of toks) clFreq[t[0]]++;
  const clLens = codeLengths(clFreq, 7);
  // 길이 부호가 기호 하나뿐이면 읽는 쪽이 0비트로 읽어요. 그래도 길이는 1로 적어 둡니다.
  const clCodes = canonicalCodes(clLens), clUsed = clFreq.filter((x) => x > 0).length;
  let num = 19; while (num > 4 && clLens[CL_ORDER[num - 1]] === 0) num--;
  bw.put(0, 1); // 보통 부호
  bw.put(num - 4, 4);
  for (let k = 0; k < num; k++) bw.put(clLens[CL_ORDER[k]], 3);
  bw.put(0, 1); // max_symbol을 따로 적지 않음
  for (const [sym, extra, nb] of toks) {
    if (clUsed > 1) bw.put(clCodes[sym], clLens[sym]);
    if (nb) bw.put(extra, nb);
  }
  const codes = canonicalCodes(lens), single = used.length === 1;
  return (s) => { if (!single) bw.put(codes[s], lens[s]); };
}

/** 길이나 거리(1 이상)를 앞자리 부호와 덧붙임 비트로. */
export function prefixEncode(v) {
  const x = v - 1;
  if (x < 4) return [x, 0, 0];
  const hb = 31 - Math.clz32(x), second = (x >> (hb - 1)) & 1, extraBits = hb - 1;
  return [2 * hb + second, extraBits, x & ((1 << extraBits) - 1)];
}

const MAX_LEN = 4096, MIN_LEN = 3, WINDOW = (1 << 20) - 120 - 1, HASH_BITS = 16, CHAIN = 24;

/** argb(Uint32Array)를 되풀이(LZ77)와 낱개 픽셀 목록으로 바꿉니다. */
function backwardRefs(argb, width) {
  const n = argb.length, head = new Int32Array(1 << HASH_BITS).fill(-1), prevPos = new Int32Array(n).fill(-1), out = [];
  const hash = (i) => ((Math.imul(argb[i], 0x9e3779b1) ^ Math.imul(argb[i + 1], 0x85ebca6b)) >>> (32 - HASH_BITS));
  const insert = (i) => { if (i + 1 < n) { const h = hash(i); prevPos[i] = head[h]; head[h] = i; } };
  const matchLen = (a, b, lim) => { let l = 0; while (l < lim && argb[a + l] === argb[b + l]) l++; return l; };
  let i = 0;
  while (i < n) {
    let bestLen = 0, bestDist = 0;
    const lim = Math.min(MAX_LEN, n - i);
    if (lim >= MIN_LEN) {
      for (const d of [1, width]) { // 바로 앞 픽셀과 바로 윗줄은 늘 살펴봐요
        if (d <= i) { const l = matchLen(i - d, i, lim); if (l > bestLen) { bestLen = l; bestDist = d; } }
      }
      if (i + 1 < n) {
        let cand = head[hash(i)], tries = 0;
        while (cand >= 0 && tries++ < CHAIN && i - cand <= WINDOW) {
          if (argb[cand + bestLen] === argb[i + bestLen]) {
            const l = matchLen(cand, i, lim);
            if (l > bestLen) { bestLen = l; bestDist = i - cand; if (l === lim) break; }
          }
          cand = prevPos[cand];
        }
      }
    }
    if (bestLen >= MIN_LEN) {
      out.push(-bestLen, bestDist);
      for (let k = 0; k < bestLen; k++) insert(i + k);
      i += bestLen;
    } else { out.push(i); insert(i); i++; }
  }
  return out;
}

/**
 * RGBA 바이트를 VP8L 데이터(‘VP8L’ 조각의 내용)로 만듭니다.
 * 반환값은 0x2f로 시작하는 바이트예요. 그대로 RIFF/WebP에 넣으면 됩니다.
 */
export function encodeVP8L({ width, height, data }) {
  if (width < 1 || height < 1 || width > 16384 || height > 16384) throw new Error('WebP 크기가 맞지 않아요');
  const n = width * height, argb = new Uint32Array(n);
  let alphaUsed = false;
  for (let i = 0; i < n; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2], a = data[i * 4 + 3];
    if (a !== 255) alphaUsed = true;
    // 완전히 투명한 픽셀의 색은 의미가 없으니 0으로 맞춰 압축이 잘 되게 해요. 그리고 초록 빼기.
    argb[i] = a === 0 ? 0 : ((a << 24) | (((r - g) & 255) << 16) | (g << 8) | ((b - g) & 255)) >>> 0;
  }
  const refs = backwardRefs(argb, width);
  const fG = new Array(256 + 24).fill(0), fR = new Array(256).fill(0), fB = new Array(256).fill(0), fA = new Array(256).fill(0), fD = new Array(40).fill(0);
  for (let k = 0; k < refs.length; k++) {
    const v = refs[k];
    if (v >= 0) { const p = argb[v]; fG[(p >>> 8) & 255]++; fR[(p >>> 16) & 255]++; fB[p & 255]++; fA[p >>> 24]++; }
    else { fG[256 + prefixEncode(-v)[0]]++; fD[prefixEncode(refs[++k] + 120)[0]]++; }
  }
  const bw = new BitWriter();
  bw.put(0x2f, 8); bw.put(width - 1, 14); bw.put(height - 1, 14); bw.put(alphaUsed ? 1 : 0, 1); bw.put(0, 3);
  bw.put(1, 1); bw.put(2, 2); // 변환: 초록 빼기
  bw.put(0, 1); // 변환 끝
  bw.put(0, 1); // 색 캐시 없음
  bw.put(0, 1); // 부호 묶음 하나
  const wG = writeCode(bw, fG), wR = writeCode(bw, fR), wB = writeCode(bw, fB), wA = writeCode(bw, fA), wD = writeCode(bw, fD);
  for (let k = 0; k < refs.length; k++) {
    const v = refs[k];
    if (v >= 0) { const p = argb[v]; wG((p >>> 8) & 255); wR((p >>> 16) & 255); wB(p & 255); wA(p >>> 24); }
    else {
      const [lc, lb, lv] = prefixEncode(-v); wG(256 + lc); if (lb) bw.put(lv, lb);
      const [dc, db, dv] = prefixEncode(refs[++k] + 120); wD(dc); if (db) bw.put(dv, db);
    }
  }
  return bw.finish();
}

/** 한 장짜리 무손실 WebP 파일. */
export function encodeWebP(img) {
  const vp8l = encodeVP8L(img), pad = vp8l.length & 1, out = new Uint8Array(20 + vp8l.length + pad), v = new DataView(out.buffer);
  out.set([82, 73, 70, 70], 0); v.setUint32(4, 12 + vp8l.length + pad, true); out.set([87, 69, 66, 80, 86, 80, 56, 76], 8);
  v.setUint32(16, vp8l.length, true); out.set(vp8l, 20);
  return out;
}
