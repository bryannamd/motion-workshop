// AI 서버(server/server.js)와 이야기하는 부분. 그림을 1024 정사각형으로 맞춰 보내고, 받은 그림을 원래 크기로 되돌립니다.
export const AI_SIZE = 1024;

export function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

/** W×H 그림을 가운데 맞춰 1024 정사각형에 넣는 위치. */
export function squareFit(W, H, S = AI_SIZE) {
  const k = S / Math.max(W, H), w = W * k, h = H * k;
  return { k, x: (S - w) / 2, y: (S - h) / 2, w, h, S };
}

export function padToSquare(src, W, H, { background = null } = {}) {
  const f = squareFit(W, H), c = canvas(f.S, f.S), x = c.getContext('2d');
  if (background) { x.fillStyle = background; x.fillRect(0, 0, f.S, f.S); }
  x.imageSmoothingQuality = 'high'; x.drawImage(src, f.x, f.y, f.w, f.h);
  return c;
}

export function unpad(img, W, H) {
  const f = squareFit(W, H, img.width), c = canvas(W, H), x = c.getContext('2d');
  x.imageSmoothingQuality = 'high'; x.drawImage(img, f.x, f.y, f.w, f.h, 0, 0, W, H);
  return c;
}

/** 마스크(1=바꿔도 됨)를 OpenAI 방식 PNG로: 바꿔도 되는 곳은 투명, 나머지는 불투명. */
export function maskCanvas(mask, W, H) {
  const sq = canvas(AI_SIZE, AI_SIZE), f = squareFit(W, H), sx = sq.getContext('2d');
  sx.fillStyle = '#000'; sx.fillRect(0, 0, AI_SIZE, AI_SIZE);
  sx.globalCompositeOperation = 'destination-out'; // 정사각형 여백은 바꾸면 안 되니 불투명하게 두고, 마스크 투명 부분만 뚫습니다
  const hole = canvas(W, H), hx = hole.getContext('2d'), hid = hx.createImageData(W, H);
  for (let i = 0; i < W * H; i++) hid.data[i * 4 + 3] = mask[i] ? 255 : 0;
  hx.putImageData(hid, 0, 0);
  sx.drawImage(hole, f.x, f.y, f.w, f.h);
  return sq;
}

/** 바꿀 곳을 분홍색으로 칠해 보여 주는 안내 그림(마스크를 받지 않는 서비스용). */
export function hintCanvas(src, mask, W, H) {
  const c = canvas(W, H), x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); x.drawImage(src, 0, 0);
  const ov = canvas(W, H), ox = ov.getContext('2d'), id = ox.createImageData(W, H);
  for (let i = 0; i < W * H; i++) if (mask[i]) { id.data[i * 4] = 255; id.data[i * 4 + 1] = 0; id.data[i * 4 + 2] = 200; id.data[i * 4 + 3] = 110; }
  ox.putImageData(id, 0, 0); x.drawImage(ov, 0, 0);
  return padToSquare(c, W, H, { background: '#ffffff' });
}

export const loadImg = (url) => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error('그림을 읽지 못했어요')); im.src = url; });

async function api(path, body, signal) {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal } : { signal });
  let d = null; try { d = await r.json(); } catch { /* 본문 없음 */ }
  if (!r.ok) throw new Error((d && d.error) || `서버 오류 (${r.status})`);
  return d;
}

/** 서버가 없으면(정적 파일로 열었을 때) null. */
export async function getProviders() {
  try { return await api('/api/providers', null, AbortSignal.timeout(4000)); } catch { return null; }
}
export const generate = (req, signal) => api('/api/generate', req, signal);
export const judge = (req, signal) => api('/api/review', req, signal);
