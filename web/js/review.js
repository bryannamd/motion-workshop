// AI가 만든 그림을 원래 그림과 비교해 엉뚱한 결과를 걸러내는 자동 검사.
// 모든 값은 0~1 비율이에요. 숫자 기준은 THRESHOLDS 한곳에 모아 두었습니다.
import { chamfer, invert } from './fill.js';

export const THRESHOLDS = {
  outside: { warn: 0.06, fail: 0.15 },   // 고르지 않은 곳이 바뀐 비율
  stray: { warn: 0.01, fail: 0.03 },     // 캐릭터 밖에 새로 생긴 덩어리 (실루엣 넓이 대비)
  palette: { warn: 0.15, fail: 0.3 },    // 원래 그림에 없던 색의 비율
  seam: { warn: 0.1, fail: 0.2 },        // 경계 바로 바깥이 어긋난 정도
  background: { warn: 0.2, fail: 0.5 },  // 그림 테두리가 칠해진 비율 (배경이 남음)
  coverage: { warn: 0.6, fail: 0.35 },   // 고른 곳에 남은 그림의 양 (원래 대비). 이보다 적으면 지워진 것
  insideMin: 0.02,                       // 프레임 만들기: 고른 곳이 이만큼은 바뀌어야 함
};

const pdiff = (a, b, i) => {
  const aa = a[i + 3] / 255, ba = b[i + 3] / 255;
  return (Math.abs(a[i] * aa - b[i] * ba) + Math.abs(a[i + 1] * aa - b[i + 1] * ba) + Math.abs(a[i + 2] * aa - b[i + 2] * ba)) / 765 + Math.abs(aa - ba) / 2;
};

/** 원래 그림의 주요 색 목록 (채널당 16단계로 묶은 뒤 자주 나온 색). */
export function paletteOf(rgba, W, H, minShare = 0.0003) {
  const bins = new Map(); let total = 0;
  for (let i = 0; i < W * H; i++) {
    if (rgba[i * 4 + 3] < 200) continue;
    const k = ((rgba[i * 4] >> 4) << 8) | ((rgba[i * 4 + 1] >> 4) << 4) | (rgba[i * 4 + 2] >> 4);
    bins.set(k, (bins.get(k) || 0) + 1); total++;
  }
  const out = [];
  for (const [k, c] of bins) if (c >= total * minShare) out.push([((k >> 8) & 15) * 16 + 8, ((k >> 4) & 15) * 16 + 8, (k & 15) * 16 + 8]);
  return out;
}

/**
 * orig, cand: 같은 크기 RGBA 바이트. mask: 바뀌어도 되는 곳(1). kind: 'fill'(가려진 곳 채우기) 또는 'frame'(새 프레임).
 * 결과: { verdict: 'pass'|'warn'|'fail', score, metrics, issues:[{key, level, msg}] }
 */
export function analyzeCandidate({ orig, cand, mask, W, H, kind = 'frame' }) {
  const n = W * H, dOut = chamfer(mask, W, H), dIn = chamfer(invert(mask), W, H);
  let outN = 0, outChanged = 0, strayN = 0, silhouette = 0, inN = 0, inChanged = 0, seamN = 0, seamSum = 0, inOrigOpaque = 0, inCandOpaque = 0;
  for (let i = 0; i < n; i++) {
    const p = i * 4, oa = orig[p + 3], ca = cand[p + 3];
    if (oa > 127) silhouette++;
    if (!mask[i]) {
      const d = dOut[i];
      if (d <= 3) { seamN++; seamSum += pdiff(orig, cand, p); continue; }
      if (oa > 16 || ca > 16) { outN++; if (pdiff(orig, cand, p) > 0.15) outChanged++; }
      if (ca > 128 && oa < 16) strayN++;
    } else {
      inN++; if (pdiff(orig, cand, p) > 0.15) inChanged++;
      if (oa > 127) inOrigOpaque++; if (ca > 127) inCandOpaque++;
    }
  }
  // 원래 그림에 없는 색
  const pal = paletteOf(orig, W, H);
  let palN = 0, palFar = 0;
  for (let i = 0; i < n; i++) {
    if (!mask[i] || cand[i * 4 + 3] < 200 || dIn[i] < 2) continue;
    const r = cand[i * 4], g = cand[i * 4 + 1], b = cand[i * 4 + 2];
    let best = Infinity;
    for (const c of pal) { const d = (r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2; if (d < best) best = d; if (best < 400) break; }
    palN++; if (best > 40 * 40) palFar++;
  }
  // 그림 테두리가 칠해졌는지 (배경이 지워지지 않음)
  let edgeN = 0, edgeOpaque = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (x > 2 && y > 2 && x < W - 3 && y < H - 3) continue;
    const p = (y * W + x) * 4; if (orig[p + 3] > 16) continue; // 원래부터 테두리에 닿은 캐릭터는 세지 않아요
    edgeN++; if (cand[p + 3] > 128) edgeOpaque++;
  }
  const metrics = {
    outside: outN ? outChanged / outN : 0,
    stray: silhouette ? strayN / silhouette : 0,
    palette: palN ? palFar / palN : 0,
    seam: seamN ? seamSum / seamN : 0,
    background: edgeN ? edgeOpaque / edgeN : 0,
    inside: inN ? inChanged / inN : 0,
    coverage: inOrigOpaque ? inCandOpaque / inOrigOpaque : 1,
  };
  const issues = [];
  const check = (key, msgWarn, msgFail) => {
    const v = metrics[key], t = THRESHOLDS[key];
    if (v > t.fail) issues.push({ key, level: 'fail', msg: msgFail });
    else if (v > t.warn) issues.push({ key, level: 'warn', msg: msgWarn });
  };
  check('outside', '고르지 않은 곳도 조금 달라졌어요', '고르지 않은 곳이 많이 달라졌어요. 다른 캐릭터처럼 그렸을 수 있어요');
  check('stray', '캐릭터 밖에 작은 얼룩이 생겼어요', '캐릭터 밖에 없던 물건이나 덩어리가 생겼어요');
  check('palette', '원래 없던 색이 조금 섞였어요', '원래 그림에 없는 색이 많아요. 그림체가 달라졌을 수 있어요');
  check('seam', '경계가 살짝 어긋나요', '경계가 많이 어긋나서 이음매가 보일 거예요');
  check('background', '배경이 조금 남았어요', '배경이 지워지지 않았어요');
  // 그림을 지워 버린 후보 (눈을 '감은' 게 아니라 없애 버림, 메우기 대신 구멍). 메우기는 몸 밖으로 튀어나온 부위가 원래 사라지므로 기준을 낮춰요.
  const cov = THRESHOLDS.coverage, covK = kind === 'fill' ? 0.5 : 1;
  if (metrics.coverage < cov.fail * covK) issues.push({ key: 'coverage', level: 'fail', msg: '고른 곳의 그림이 지워졌어요' });
  else if (metrics.coverage < cov.warn * covK) issues.push({ key: 'coverage', level: 'warn', msg: '고른 곳의 그림이 많이 줄었어요' });
  if (kind === 'frame' && metrics.inside < THRESHOLDS.insideMin) issues.push({ key: 'inside', level: 'fail', msg: '고른 부위가 거의 바뀌지 않았어요' });
  const pen = { warn: 8, fail: 35 };
  const score = Math.max(0, 100 - issues.reduce((a, x) => a + pen[x.level], 0));
  const verdict = issues.some((x) => x.level === 'fail') ? 'fail' : issues.length ? 'warn' : 'pass';
  return { verdict, score, metrics, issues };
}

/** 사람이 볼 비교용 차이 그림: 바뀐 곳일수록 진한 빨강, 고른 곳의 테두리는 파랑. */
export function diffImage(orig, cand, mask, W, H) {
  const out = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const p = i * 4, d = Math.min(1, pdiff(orig, cand, p) * 3), g = 235 - (orig[p] + orig[p + 1] + orig[p + 2]) / 3 * 0.35;
    out[p] = g + (255 - g) * d; out[p + 1] = g * (1 - d); out[p + 2] = g * (1 - d); out[p + 3] = 255;
    if (mask[i] && ((i % W > 0 && !mask[i - 1]) || (i % W < W - 1 && !mask[i + 1]) || (i >= W && !mask[i - W]) || (i < W * (H - 1) && !mask[i + W]))) {
      out[p] = 40; out[p + 1] = 120; out[p + 2] = 255;
    }
  }
  return out;
}

/** AI 검토(선택)의 판정을 자동 검사 결과에 합칩니다. */
export function mergeJudge(result, judge) {
  if (!judge || !judge.available) return result;
  const issues = result.issues.slice();
  if (judge.verdict === 'fail' || judge.same_character === false) issues.push({ key: 'judge', level: 'fail', msg: `AI 검토: ${judge.reason_ko || '원래 캐릭터와 달라 보여요'}` });
  else if (judge.verdict === 'warn') issues.push({ key: 'judge', level: 'warn', msg: `AI 검토: ${judge.reason_ko || '조금 어색해요'}` });
  const verdict = issues.some((x) => x.level === 'fail') ? 'fail' : issues.length ? 'warn' : 'pass';
  const score = Math.round((result.score + (Number.isFinite(judge.score) ? judge.score : result.score)) / 2);
  return { ...result, issues, verdict, score, judge };
}
