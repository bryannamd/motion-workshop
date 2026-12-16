// 작업 파일과 미리 나눈 캐릭터(presets.json)를 안전하게 읽는 도우미.
import { MOTION_IDS, WHOLE_MOTIONS } from './motion.js';

const num = (v, lo, hi, d) => { const n = +v; return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const pt = (p, W, H) => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(+v))
  ? [Math.round(num(p[0], 0, W, 0)), Math.round(num(p[1], 0, H, 0))] : null;
const isImageData = (s) => typeof s === 'string' && /^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/.test(s) && s.length < 20_000_000;

export function sanitizeWhole(w) {
  w = w && typeof w === 'object' ? w : {};
  return { motion: WHOLE_MOTIONS.includes(w.motion) ? w.motion : 'none', amt: num(w.amt, 0, 2, 1), speed: [1, 2, 3, 4].includes(+w.speed) ? +w.speed : 1 };
}

/** 자동 다시 그리기 설정. 없거나 false면 잘라 낸 그대로예요(검사 반복이 더 나은 쪽을 골라 넣어요). */
export function sanitizeRedraw(r) {
  if (!r || typeof r !== 'object') return false;
  return { smooth: num(r.smooth, 0, 2, 1), seam: ['open', 'keep'].includes(r.seam) ? r.seam : 'line' };
}

/** AI가 따로 통째로 다시 그린 레이어 그림. key는 그릴 때의 부위 모양 열쇠예요(모양이 바뀌면 안 써요). */
export function sanitizeSprite(sp, W = 4096, H = 4096) {
  if (!sp || typeof sp !== 'object' || !isImageData(sp.png)) return null;
  return { png: sp.png, x: Math.round(num(sp.x, -W, W, 0)), y: Math.round(num(sp.y, -H, H, 0)), key: String(sp.key || '').slice(0, 60), from: String(sp.from || '').slice(0, 60) };
}

export function sanitizeLayers(arr, W = 4096, H = 4096) {
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, 12).map((L, i) => {
    if (!L || typeof L !== 'object') return null;
    const shapes = (Array.isArray(L.shapes) ? L.shapes : [])
      .map((s) => (Array.isArray(s) ? s.map((p) => pt(p, W, H)).filter(Boolean).slice(0, 200) : []))
      .filter((s) => s.length >= 3).slice(0, 12);
    if (!shapes.length) return null;
    const frames = (Array.isArray(L.frames) ? L.frames : [])
      .filter((f) => f && isImageData(f.png)).slice(0, 8)
      .map((f, k) => ({
        name: String(f.name || `프레임 ${k + 1}`).slice(0, 30), png: f.png,
        x: Math.round(num(f.x, 0, W, 0)), y: Math.round(num(f.y, 0, H, 0)),
        prompt: String(f.prompt || '').slice(0, 300),
      }));
    return {
      name: String(L.name || `부위 ${i + 1}`).slice(0, 30),
      motion: MOTION_IDS.has(L.motion) ? L.motion : 'none',
      amt: num(L.amt, 0, 2, 1),
      speed: [1, 2, 3, 4].includes(+L.speed) ? +L.speed : 2,
      phase: num(L.phase, 0, 1, 0),
      z: L.z === 'back' ? 'back' : 'front',
      pivot: pt(L.pivot, W, H) || shapes[0][0],
      shapes,
      // 자르기 방식: 'snap'(외곽선 맞춤, 기본) 또는 'polygon'(다각형 그대로)
      cut: L.cut === 'polygon' ? 'polygon' : 'snap',
      frames,
      frameMode: L.frameMode === 'cycle' ? 'cycle' : 'flash',
      frameSpeed: [1, 2, 3, 4].includes(+L.frameSpeed) ? +L.frameSpeed : 1,
      // 자동 다시 그리기: false면 잘라 낸 그대로, 아니면 { smooth: 실루엣 다듬기 0~2, seam: 'line'|'open'|'keep' }
      redraw: sanitizeRedraw(L.redraw),
      // AI가 통째로 다시 그린 레이어 그림(있으면 잘라 낸 조각 대신 써요)
      sprite: sanitizeSprite(L.sprite, W, H),
    };
  }).filter(Boolean);
}

/** 작업 파일(JSON)을 검사해 쓸 수 있는 모양으로 돌려줍니다. 잘못된 파일이면 오류를 던집니다. */
export function parseProject(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new Error('JSON 파일이 아니에요'); }
  if (!d || d.app !== 'motion-workshop' || !isImageData(d.image)) throw new Error('움직임 공방 작업 파일이 아니에요');
  return {
    name: String(d.name || '작업').slice(0, 60),
    image: d.image,
    whole: sanitizeWhole(d.whole),
    layers: sanitizeLayers(d.layers),
    loop: num(d.loop, 1, 4, 2),
    baseFill: isImageData(d.baseFill) ? d.baseFill : null,
    baseFillKey: typeof d.baseFillKey === 'string' ? d.baseFillKey.slice(0, 200) : null,
  };
}

/** 부위 모양(과 자르기 방식)이 바뀌었는지 알아보는 열쇠. AI로 메운 몸 그림이 아직 맞는지 확인할 때 씁니다. */
/** 몸 그림에서 떼어 내지 않는 부위: 움직이지 않거나(멈춤), 제자리에서 감은 눈 그림으로 바뀌기만 하는(깜빡) 부위. */
export const staticLayer = (L) => L.motion === 'none' || L.motion === 'blink';

export function shapesKey(layers) {
  let h = 2166136261;
  // 예전 파일처럼 자르기 방식이 없으면 열쇠도 예전과 같게 둬요(저장된 AI 몸 그림을 그대로 쓰도록).
  // 몸 뒤 부위는 앞뒤와 기준점에 따라 선과 메울 곳이 달라져 함께 넣어요.
  // 몸에서 떼어 내지 않는 부위는 표시해요. 떼어 낼 곳이 바뀌면 AI로 메운 몸 그림도 다시 만들어야 하니까요.
  const s = JSON.stringify(layers.map((L) => { const k = L.cut === 'polygon' ? { s: L.shapes, c: 'p' } : L.shapes; if (staticLayer(L)) return { k, st: 1 }; const kk = L.redraw ? { k, r: L.redraw } : k; return L.z === 'back' ? { k: kk, b: L.pivot } : kk; }));
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36) + ':' + layers.length;
}
