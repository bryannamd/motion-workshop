// 연습용(가짜) 그림 생성기. 키 없이 전체 과정을 시험해 볼 수 있게, 일부러 좋은 후보와 엉뚱한 후보를 섞어 돌려줍니다.
// 좋은 후보: 고른 곳만 바뀜 / 엉뚱한 후보: 색이 바뀌고 캐릭터 밖에 덩어리가 생김 → 자동 검사에서 걸러져야 해요.
import { decodePNG, encodePNG, parseDataUrl, toDataUrl } from '../png.js';
import { fillHiddenRGBA, maskBBox } from '../../web/js/fill.js';

/** OpenAI 방식 마스크(투명=바꿔도 됨)를 1/0 배열로. */
export function editableFromMask(maskRGBA, W, H) {
  const m = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) m[i] = maskRGBA[i * 4 + 3] < 128 ? 1 : 0;
  return m;
}

function goodCandidate(img, edit, W, H, kind, variant) {
  const base = fillHiddenRGBA(img, edit, W, H);
  if (kind === 'fill') return base;
  // 고른 곳의 원래 그림을 세로로 눌러 붙입니다(눈 감은 듯한 모양). variant마다 조금 다르게.
  const bb = maskBBox(edit, W, H); if (!bb) return base;
  const cy = (bb[1] + bb[3]) / 2, k = 0.3 + 0.08 * variant, out = new Uint8ClampedArray(base);
  for (let y = bb[1]; y < bb[3]; y++) for (let x = bb[0]; x < bb[2]; x++) {
    const i = y * W + x; if (!edit[i]) continue;
    const sy = Math.round(cy + (y - cy) / k); if (sy < 0 || sy >= H || !edit[sy * W + x]) continue;
    const s = (sy * W + x) * 4, a = img[s + 3] / 255; if (!a) continue;
    for (let c = 0; c < 3; c++) out[i * 4 + c] = img[s + c] * a + out[i * 4 + c] * (1 - a);
    out[i * 4 + 3] = Math.max(out[i * 4 + 3], img[s + 3]);
  }
  return out;
}

function badCandidate(img, edit, W, H, kind) {
  const out = goodCandidate(img, edit, W, H, kind, 0);
  for (let i = 0; i < W * H; i++) { // 색을 크게 돌립니다 (다른 캐릭터처럼 보이게)
    const p = i * 4; if (!out[p + 3]) continue;
    const r = out[p], g = out[p + 1], b = out[p + 2]; out[p] = b; out[p + 1] = r; out[p + 2] = g;
  }
  const cx = Math.round(W * 0.12), cy = Math.round(H * 0.12), r = Math.round(W * 0.06); // 캐릭터 밖의 덩어리
  for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
    if (x < 0 || y < 0 || x >= W || y >= H || (x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
    const p = (y * W + x) * 4; out[p] = 230; out[p + 1] = 40; out[p + 2] = 200; out[p + 3] = 255;
  }
  return out;
}

export const mockProvider = {
  id: 'mock', name: '연습용 생성기 (가짜, 무료)', transparent: true,
  ready: (cfg) => cfg.mock,
  async generate({ image, mask, kind, n }) {
    const im = decodePNG(parseDataUrl(image).buf), mk = decodePNG(parseDataUrl(mask).buf);
    if (im.width !== mk.width || im.height !== mk.height) throw new Error('그림과 마스크 크기가 달라요');
    const { width: W, height: H } = im, edit = editableFromMask(mk.data, W, H);
    const out = [];
    for (let i = 0; i < n; i++) {
      const px = i % 2 === 1 ? badCandidate(im.data, edit, W, H, kind) : goodCandidate(im.data, edit, W, H, kind, i / 2);
      out.push(toDataUrl(encodePNG({ width: W, height: H, data: px })));
    }
    return out;
  },
};
