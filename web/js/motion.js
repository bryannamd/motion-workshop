// 움직임 계산. 모든 변환은 canvas setTransform과 같은 [a,b,c,d,e,f] 행렬입니다.
// DOM을 쓰지 않으므로 Node 테스트에서도 그대로 불러올 수 있어요.

export const MOTIONS = [
  ['none', '멈춤'], ['wave', '흔들기'], ['tilt', '갸웃'], ['flap', '파닥'], ['float', '둥실'], ['sway', '좌우로'],
  ['bounce', '통통'], ['breathe', '숨쉬기'], ['blink', '깜빡'], ['twinkle', '반짝'],
];
export const WHOLE_MOTIONS = ['none', 'breathe', 'bounce', 'float', 'sway', 'tilt'];
export const MOTION_NAMES = Object.fromEntries(MOTIONS);
export const MOTION_IDS = new Set(MOTIONS.map((m) => m[0]));

export const I = () => [1, 0, 0, 1, 0, 0];
export const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
export const T = (x, y) => [1, 0, 0, 1, x, y];
export const rotAbout = (a, px, py) => {
  const c = Math.cos(a), s = Math.sin(a);
  return mul(T(px, py), mul([c, s, -s, c, 0, 0], T(-px, -py)));
};
export const scaleAbout = (sx, sy, px, py) => mul(T(px, py), mul([sx, 0, 0, sy, 0, 0], T(-px, -py)));
export const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const DEG = Math.PI / 180;

/** 반복 안에서의 위치 p(0~1). u는 전체 반복의 진행도, speed는 한 반복에 몇 번 움직이는지. */
export const phaseOf = (u, speed, phase) => (((u * speed + phase) % 1) + 1) % 1;

/** 깜빡임 창: p가 0 또는 1 근처일 때 1, 그 밖에서는 0. */
export const blinkAmount = (p, w = 0.07) => {
  const d = Math.min(p, 1 - p);
  return d < w ? 1 - d / w : 0;
};

export function motionM(kind, u, amt, speed, phase, pv, idx) {
  amt = Number.isFinite(amt) ? amt : 1;
  const p = phaseOf(u, speed || 1, phase || 0), th = 2 * Math.PI * p, s = Math.sin(th);
  switch (kind) {
    case 'wave': return rotAbout(amt * 14 * DEG * s, pv[0], pv[1]);
    case 'tilt': return rotAbout(amt * 7 * DEG * s, pv[0], pv[1]);
    case 'flap': return rotAbout(amt * 20 * DEG * (s > 0 ? s : s * 0.6), pv[0], pv[1]);
    case 'float': return T(0, amt * 7 * s);
    case 'sway': return T(amt * 8 * s, 0);
    case 'bounce': {
      const h = Math.sin(Math.PI * p), k = Math.pow(1 - h, 6);
      return mul(T(0, -amt * 22 * h), scaleAbout(1 + 0.08 * amt * k, 1 - 0.08 * amt * k, pv[0], pv[1]));
    }
    case 'breathe': return scaleAbout(1 - amt * 0.012 * s, 1 + amt * 0.03 * s, pv[0], pv[1]);
    case 'blink': return I(); // 깜빡임은 크기를 줄이지 않고 감은 눈 그림으로 바꿔 보여 줘요(frameIndexAt)
    case 'twinkle': {
      const q = Math.sin(th + (idx || 0) * 1.7);
      return mul(rotAbout(amt * 10 * DEG * q, pv[0], pv[1]), scaleAbout(1 + amt * 0.22 * q, 1 + amt * 0.22 * q, pv[0], pv[1]));
    }
    default: return I();
  }
}

/** 조각마다 자기 가운데를 축으로 쓰는 움직임. */
export const perPiece = (k) => k === 'blink' || k === 'twinkle';

/**
 * 프레임 바꾸기. 부위에 AI로 만든 다른 그림(프레임)이 있을 때 지금 보여 줄 번호를 돌려줍니다.
 * 0은 원래 그림, 1부터는 layer.frames[i-1].
 *  - 'flash': 대부분 원래 그림, 잠깐 첫 번째 프레임 (눈 감기 같은 것)
 *  - 'cycle': 원래 그림과 프레임들을 차례로 돌아가며
 * 움직임이 '깜빡'이고 AI 프레임이 없으면, 만들 때 자동으로 그린 감은 눈 그림을 프레임 1로 써요.
 */
export function frameIndexAt(layer, u) {
  const n = Array.isArray(layer.frames) ? layer.frames.length : 0;
  if (!n && layer.motion === 'blink') { // AI 프레임이 없으면 자동으로 만든 감은 눈 그림(프레임 1)을 잠깐 보여 줘요
    const p = phaseOf(u, layer.speed || 1, layer.phase || 0);
    return blinkAmount(p, 0.06) > 0 ? 1 : 0;
  }
  if (!n) return 0;
  const p = phaseOf(u, layer.frameSpeed || layer.speed || 1, layer.phase || 0);
  if ((layer.frameMode || 'flash') === 'flash') return blinkAmount(p, 0.06) > 0 ? 1 : 0;
  return Math.min(n, Math.floor(p * (n + 1)));
}
