// SVG 내보내기에 쓰는 CSS 애니메이션 문자열 만들기.
const r4 = (v) => +v.toFixed(4);
const same = (mats) => mats.every((m) => m.every((v, j) => Math.abs(v - mats[0][j]) < 1e-5));

/** mats: 한 반복 동안 고르게 뽑은 행렬들(처음과 끝 포함). */
export function transformCss(id, mats, loopSec) {
  if (same(mats)) return `#${id}{transform:matrix(${mats[0].map(r4).join(',')})}`;
  const N = mats.length - 1;
  const steps = mats.map((m, i) => `${r4(i / N * 100)}%{transform:matrix(${m.map(r4).join(',')})}`).join('');
  return `@keyframes k${id}{${steps}}#${id}{animation:k${id} ${loopSec}s linear infinite}`;
}

/** visible: 각 시점에 보이면 true. 프레임 바꾸기(AI 프레임)에 씁니다. */
export function visibilityCss(id, visible, loopSec) {
  if (visible.every((v) => v === visible[0])) return `#${id}{opacity:${visible[0] ? 1 : 0}}`;
  const N = visible.length - 1;
  const steps = visible.map((v, i) => `${r4(i / N * 100)}%{opacity:${v ? 1 : 0}}`).join('');
  return `@keyframes v${id}{${steps}}#${id}{animation:v${id} ${loopSec}s step-end infinite}`;
}

export const escAttr = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
