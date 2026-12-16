// 작업 파일(프로젝트) 다루기와 한 장면 그리기. 화면 없이 Node에서 돌아가요.
// 작업 파일 모양은 웹 화면(web/)의 "작업 저장"과 같아서, 여기서 만든 파일을 화면에서 그대로 열 수 있어요.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { decodePNG, encodePNG, parseDataUrl, toDataUrl } from '../server/png.js';
import { motionM, perPiece, mul, frameIndexAt } from '../web/js/motion.js';
import { sanitizeLayers, sanitizeWhole, parseProject, shapesKey, staticLayer } from '../web/js/layers.js';
import { removeWhiteBackground } from '../web/js/fill.js';
import { redrawPiece } from '../web/js/redraw.js';
import { analyze, cutShape, fillHiddenSnap, closedEyes, behindClear, backSplit } from '../web/js/snap.js';
import { resize, asPiece, drawTransformed, fromPremul, alphaBBox, flatten, parseColor, crop } from './raster.js';

export const MAX_SIDE = 1024; // 화면처럼 긴 쪽을 1024 이하로 맞춰요
export const MAX_PIXELS = 4096 * 4096; // 이보다 큰 그림은 풀기 전에 거절해요(메모리를 지키려고)

/** PNG 머리말(IHDR)만 보고 크기를 확인한 뒤 풀어요. */
function decodeChecked(b, what) {
  if (b.length >= 24) {
    const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
    if (!w || !h || w * h > MAX_PIXELS) throw new Error(`${what}이 너무 커요 (${w}×${h}). 4096×4096 이하로 줄여서 주세요`);
  }
  return decodePNG(b);
}

/** PNG 파일이나 바이트를 RGBA 그림으로. 다른 형식이면 알기 쉬운 오류를 냅니다. */
export function decodeImage(buf, what = '그림') {
  const b = Buffer.from(buf);
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50) return decodeChecked(b, what);
  const kind = b[0] === 0xff && b[1] === 0xd8 ? 'JPEG' : b.toString('latin1', 8, 12) === 'WEBP' ? 'WebP' : '알 수 없는 형식';
  throw new Error(`${what}이 ${kind}예요. PNG로 바꿔서 주세요 (예: python -c "from PIL import Image; Image.open('a.jpg').save('a.png')")`);
}
export async function readImage(path, what) { return decodeImage(await readFile(path), what); }
export const pngDataUrl = (img) => toDataUrl(encodePNG(img));
export const imageFromDataUrl = (s, what = '그림') => decodeChecked(Buffer.from(parseDataUrl(s, ['image/png']).buf), what);
export const hashOf = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** 그림 크기를 화면과 똑같이 맞춥니다(긴 쪽 1024 이하). */
export function fitImage(img) {
  const sc = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  if (sc === 1) return img;
  return resize(img, Math.max(1, Math.round(img.width * sc)), Math.max(1, Math.round(img.height * sc)));
}

/** 새 작업 만들기. image: RGBA 그림. */
export function newProject(img, { name = '캐릭터', removeWhite = false } = {}) {
  let im = fitImage(img);
  let removed = 0;
  if (removeWhite) { im = { ...im, data: new Uint8ClampedArray(im.data) }; removed = removeWhiteBackground(im.data, im.width, im.height, { onlyIfOpaque: true }); }
  return {
    project: { app: 'motion-workshop', v: 2, name: String(name).slice(0, 60), image: pngDataUrl(im), whole: { motion: 'breathe', amt: 1, speed: 1 }, layers: [], loop: 2, baseFill: null, baseFillKey: null },
    removedWhite: removed,
  };
}

/** 작업 파일 읽기. 화면과 같은 검사(parseProject)를 거쳐요. */
export async function loadProject(path) {
  let text;
  try { text = await readFile(path, 'utf8'); } catch { throw new Error(`작업 파일을 읽지 못했어요: ${path}`); }
  const p = parseProject(text);
  if (!p.image.startsWith('data:image/png')) throw new Error('작업 파일의 그림이 PNG가 아니에요. 화면에서 PNG로 다시 저장해 주세요');
  const img = imageFromDataUrl(p.image);
  return { app: 'motion-workshop', v: 2, ...p, layers: sanitizeLayers(p.layers, img.width, img.height), _img: img };
}

/** 작업 파일 저장. 쓰는 도중 끊겨도 원래 파일이 망가지지 않게 임시 파일에 쓴 뒤 바꿔 넣어요. */
export async function saveProject(path, project) {
  const { _img, _built, _snap, ...data } = project; // 내부 캐시는 저장하지 않아요
  const out = { app: 'motion-workshop', v: 2, name: data.name, image: data.image, whole: data.whole, layers: data.layers, loop: data.loop, baseFill: data.baseFill || null, baseFillKey: data.baseFillKey || null };
  await mkdir(dirname(resolve(path)), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(out));
  await rename(tmp, path);
}

export const projectImage = (p) => p._img || (p._img = imageFromDataUrl(p.image));

/* ---------- 부위 모양 ---------- */

/** 에이전트가 쓰기 쉬운 모양(사각형, 타원, 점 목록)을 점 목록으로 바꿉니다. */
export function shapeToPolygon(s) {
  if (Array.isArray(s)) return s;
  if (!s || typeof s !== 'object') throw new Error('모양을 알 수 없어요');
  if (Array.isArray(s.polygon)) return s.polygon;
  if (['x', 'y', 'w', 'h'].every((k) => Number.isFinite(+s[k]))) {
    const x = +s.x, y = +s.y, w = +s.w, h = +s.h;
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  }
  if (['cx', 'cy', 'rx', 'ry'].every((k) => Number.isFinite(+s[k]))) {
    const N = 28, rot = (+s.angle || 0) * Math.PI / 180;
    return [...Array(N)].map((_, i) => {
      const t = (i / N) * 2 * Math.PI, ex = +s.rx * Math.cos(t), ey = +s.ry * Math.sin(t);
      return [+s.cx + ex * Math.cos(rot) - ey * Math.sin(rot), +s.cy + ex * Math.sin(rot) + ey * Math.cos(rot)];
    });
  }
  throw new Error('모양은 polygon(점 목록), 사각형 {x,y,w,h}, 타원 {cx,cy,rx,ry} 중 하나로 주세요');
}

/**
 * 부위 정하기. parts: [{ name, shapes|shape, motion, amt, speed, phase, z, pivot, cut, frameMode, frameSpeed }]
 * replace가 true면 목록 전체를 바꾸고, 아니면 이름이 같은 부위만 고치거나 새로 더해요.
 * 모양이 바뀐 부위의 AI 프레임은 위치가 맞지 않으니 지워요(돌려주는 notes에 적어요).
 */
export function setParts(project, parts, { replace = false, whole, loop } = {}) {
  const img = projectImage(project), W = img.width, H = img.height, notes = [];
  if (!Array.isArray(parts)) throw new Error('parts는 목록이어야 해요');
  const before = new Map(project.layers.map((L) => [L.name, L]));
  const next = replace ? [] : project.layers.slice();
  for (const raw of parts) {
    if (!raw || typeof raw !== 'object' || !String(raw.name || '').trim()) throw new Error('부위마다 name이 필요해요');
    const name = String(raw.name).trim().slice(0, 30), old = before.get(name);
    const given = raw.shapes ?? (raw.shape ? [raw.shape] : null);
    const shapes = given ? given.map(shapeToPolygon) : old ? old.shapes : null;
    if (!shapes) throw new Error(`"${name}" 부위의 모양(shape 또는 shapes)이 필요해요`);
    const cand = sanitizeLayers([{ ...(old || {}), ...raw, name, shapes, frames: old ? old.frames : [] }], W, H)[0];
    if (!cand) throw new Error(`"${name}" 부위 모양이 그림 안에서 점 3개 이상이 되지 않아요`);
    if (raw.pivot === undefined && !old) cand.pivot = defaultPivot(cand.shapes);
    if (old && cand.frames.length && JSON.stringify(old.shapes) !== JSON.stringify(cand.shapes)) { notes.push(`"${name}" 모양이 바뀌어서 AI 프레임 ${cand.frames.length}개를 지웠어요`); cand.frames = []; }
    const at = next.findIndex((L) => L.name === name);
    if (at >= 0) next[at] = cand; else next.push(cand);
  }
  if (next.length > 12) throw new Error('부위는 12개까지예요');
  project.layers = next;
  if (whole !== undefined) project.whole = sanitizeWhole({ ...project.whole, ...whole });
  if (loop !== undefined) project.loop = Math.max(1, Math.min(4, +loop || 2));
  if (project.baseFill && !bodyFillMatches(project)) notes.push('부위 모양이 바뀌어서 AI로 메운 몸 그림 대신 기본 메우기를 써요');
  delete project._built;
  return notes;
}

export function removeParts(project, names) {
  const set = new Set(names), before = project.layers.length;
  project.layers = project.layers.filter((L) => !set.has(L.name));
  delete project._built;
  return before - project.layers.length;
}

/** 돌림축 기본값: 모양의 가운데. 사용자가 팔이면 어깨 쪽으로 옮기는 게 좋아요. */
function defaultPivot(shapes) {
  const pts = shapes.flat(), xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.round((Math.min(...xs) + Math.max(...xs)) / 2), Math.round((Math.min(...ys) + Math.max(...ys)) / 2)];
}

/* ---------- 조각 자르기 (화면의 build와 같은 일) ---------- */

/** 그림의 선·색 면 분석. 그림이 같으면 한 번만 계산해요. */
export function snapAnalysis(project) {
  const src = projectImage(project);
  if (!project._snap || project._snap.img !== src) project._snap = { img: src, A: analyze(src.data, src.width, src.height) };
  return project._snap.A;
}

/** 부위 하나(모양 하나)를 잘라낸 마스크. 화면, 미리보기, 내보내기가 모두 이걸 써요. */
export function cutOf(project, L, sh) { return cutShape(snapAnalysis(project), L, sh); }

/** 몸 뒤 부위가 있던 자리를 몸 그림에서 투명하게 해요(선 없이 이어진 곳은 조금 남겨 덧대요). AI 그림에도 똑같이 해요. */
export function clearBehind(base, clear) {
  for (let i = 0; i < clear.length; i++) if (clear[i]) base.data[i * 4 + 3] = 0;
}

/** AI가 그린 몸 그림이 지금 부위 모양에 맞는지 */
export const bodyFillMatches = (project) => { const k = shapesKey(project.layers); return !!project.baseFill && (project.baseFillKey === k || project.baseFillKey === `full:${k}`); };

/** 레이어의 AI 그림(모양이 그릴 때와 같을 때만). 망가졌으면 없는 것으로 봐요. */
export function layerSprite(L) {
  if (!L.sprite || L.sprite.key !== shapesKey([{ ...L, redraw: false }])) return null;
  try { return { img: imageFromDataUrl(L.sprite.png, 'AI 레이어 그림'), x: L.sprite.x, y: L.sprite.y }; } catch { return null; }
}

export function build(project) {
  if (project._built) return project._built;
  const src = projectImage(project), { width: W, height: H } = src;
  const pieces = [], region = new Uint8Array(W * H), behind = new Uint8Array(W * H), cuts = [];
  const ov = project._spriteOverride; // 검사할 때 잠깐 끼워 보는 레이어 그림
  const sprites = project.layers.map((L, li) => (ov && ov.li === li ? ov : layerSprite(L)));
  project.layers.forEach((L, li) => L.shapes.forEach((sh, si) => {
    if (sh.length < 3) return;
    const c = cutOf(project, L, sh), [x0, y0, x1, y1] = c.box;
    cuts.push({ li, si, ...c });
    if (!c.count || x1 <= x0 || y1 <= y0) return;
    const still = staticLayer(L);
    // 움직이는 부위는 설정에 따라 잘라 낸 픽셀 대신 자동으로 다시 그린 조각을 써요(redraw: false면 잘라 낸 그대로)
    const re = !still && L.redraw ? redrawPiece(src.data, snapAnalysis(project), c.mask, c.box, L.redraw) : null;
    const piece = re ? re.img : crop(src, x0, y0, x1 - x0, y1 - y0), px = re ? re.x : x0, py = re ? re.y : y0;
    // 몸 뒤 부위: 붙은 몸 쪽은 비우고, 부위 뒤에 있던 다른 그림(구름 등) 쪽은 이어 그려 메워요
    const over = L.z === 'back' && !still ? backSplit(snapAnalysis(project), c.mask, c.box, L.pivot) : null;
    for (let y = 0; y < piece.height; y++) for (let x = 0; x < piece.width; x++) {
      const gi = (py + y) * W + (px + x);
      if (!c.mask[gi]) { if (!re) piece.data[(y * piece.width + x) * 4 + 3] = 0; }
      else if (still) continue; // 움직이지 않는 부위는 몸 그림에 그대로 남겨요
      else if (re && !re.shape[gi]) continue; // 다시 그린 레이어가 덮지 않는 픽셀(이웃 선 토막)도 몸 그림에 그대로 남겨요
      else if (L.z === 'back' && !over[gi]) behind[gi] = 1; // 몸 뒤 부위 자리는 몸 그림에서 비워요(메우면 부위를 가려요)
      else region[gi] = 1;
    }
    const xs = sh.map((p) => p[0]), ys = sh.map((p) => p[1]);
    if (!still && sprites[li]) return; // AI가 통째로 다시 그린 레이어가 있으면 그 그림 하나를 써요(아래)
    pieces.push({ li, si, ...asPiece(piece), img: piece, x: px, y: py, cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2 });
  }));
  sprites.forEach((sp, li) => {
    if (!sp || staticLayer(project.layers[li])) return;
    const pts = project.layers[li].shapes.flat(), xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    pieces.push({ li, si: 0, ...asPiece(sp.img), img: sp.img, x: sp.x, y: sp.y, cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2, sprite: true });
  });
  const data = src.data;
  const key = shapesKey(project.layers);
  let base, aiBase = false;
  let b = null;
  // 'full:' + key 는 부르는 AI가 몸 레이어를 통째로 그린 것: 몸 뒤 부위 자리까지 AI 그림 그대로 써요(따로 비우지 않아요)
  const bo = project._baseOverride; // 검사할 때 잠깐 끼워 보는 몸 그림 { img, full }
  const fullBase = bo ? !!bo.full : !!project.baseFill && project.baseFillKey === `full:${key}`;
  if (bo) b = { width: W, height: H, data: new Uint8ClampedArray(bo.img.data) };
  else if (project.baseFill && (project.baseFillKey === key || fullBase)) {
    try { b = imageFromDataUrl(project.baseFill, 'AI로 메운 몸 그림'); } catch { b = null; } // 망가졌으면 기본 메우기로 돌아가요
  }
  if (b) { base = b.width === W && b.height === H ? b : resize(b, W, H); aiBase = true; }
  else base = { width: W, height: H, data: region.some((v) => v) ? fillHiddenSnap(data, region, W, H, snapAnalysis(project), behind) : new Uint8ClampedArray(data) };
  if (behind.some((v) => v) && !(aiBase && fullBase)) clearBehind(base, behindClear(data, region, behind, W, H, snapAnalysis(project), base.data));
  const frames = project.layers.map((L, li) => {
    if (L.motion === 'blink' && !(L.frames || []).length) { // 감은 눈 그림을 만들어 프레임 1로
      const lid = closedEyes(data, cuts.filter((c) => c.li === li && c.count).map((c) => c.mask), W, H, snapAnalysis(project));
      return lid ? [{ ...asPiece(lid.img), img: lid.img, x: lid.x, y: lid.y, cx: lid.x + lid.img.width / 2, cy: lid.y + lid.img.height / 2 }] : [];
    }
    return (L.frames || []).map((f) => {
      try { const im = imageFromDataUrl(f.png); return { ...asPiece(im), img: im, x: f.x, y: f.y, cx: f.x + im.width / 2, cy: f.y + im.height / 2 }; } catch { return null; }
    });
  });
  const bb = alphaBBox(src) || [0, 0, W, H];
  project._built = { W, H, pieces, region, behind, cuts, key, aiBase, frames, base, basePiece: asPiece(base), wholePivot: [Math.round((bb[0] + bb[2]) / 2), bb[3]] };
  return project._built;
}

const wholeM = (p, B, u) => motionM(p.whole.motion, u, p.whole.amt, p.whole.speed || 1, 0, B.wholePivot, 0);
export const pieceM = (L, u, center, idx) => motionM(L.motion, u, L.amt, L.speed, L.phase, perPiece(L.motion) ? center : L.pivot, idx);

/** 시점 u(0~1)의 그리기 목록. 화면의 drawList와 같아요. */
export function drawList(project, u) {
  const B = build(project), out = { back: [], front: [] }, wm = wholeM(project, B, u);
  project.layers.forEach((L, li) => {
    const fi = frameIndexAt(L, u), z = L.z === 'back' ? 'back' : 'front';
    const fr = fi > 0 && B.frames[li] && B.frames[li][fi - 1];
    if (fr) { out[z].push({ piece: fr, x: fr.x, y: fr.y, m: mul(wm, pieceM(L, u, [fr.cx, fr.cy], 0)) }); return; }
    B.pieces.forEach((p) => { if (p.li === li) out[z].push({ piece: p, x: p.x, y: p.y, m: mul(wm, pieceM(L, u, [p.cx, p.cy], p.si)) }); });
  });
  return { ...out, wm };
}

/** 시점 u의 장면을 원래 크기로 그립니다. bg: 'none' 또는 '#rrggbb'. */
export function renderFrame(project, u, { bg = 'none' } = {}) {
  const B = build(project), { W, H } = B, dst = new Float32Array(W * H * 4), L = drawList(project, u);
  for (const e of L.back) drawTransformed(dst, W, H, e.piece, e.x, e.y, e.m);
  drawTransformed(dst, W, H, B.basePiece, 0, 0, L.wm);
  for (const e of L.front) drawTransformed(dst, W, H, e.piece, e.x, e.y, e.m);
  let img = fromPremul(dst, W, H);
  const rgb = bg && bg !== 'none' ? parseColor(bg) : null;
  if (bg && bg !== 'none' && !rgb) throw new Error('배경색은 none 또는 #rrggbb로 주세요');
  if (rgb) img = flatten(img, rgb);
  return img;
}

/** 내보낼 크기에 맞춰 그립니다(원래 크기로 그린 뒤 줄이거나 늘려요). */
export function renderSized(project, u, { bg = 'none', w, h } = {}) {
  const img = renderFrame(project, u, { bg });
  return w && h && (w !== img.width || h !== img.height) ? resize(img, w, h) : img;
}

/** 작업 요약 (도구가 돌려주는 글). */
export function summary(project) {
  const img = projectImage(project);
  return {
    name: project.name, size: [img.width, img.height], loopSeconds: project.loop, whole: project.whole,
    usesAiBody: bodyFillMatches(project),
    parts: project.layers.map((L) => ({ name: L.name, redraw: L.redraw || false, aiLayer: !!layerSprite(L), motion: L.motion, amt: L.amt, speed: L.speed, phase: L.phase, z: L.z, pivot: L.pivot, cut: L.cut, shapes: L.shapes.length, frames: (L.frames || []).map((f) => f.name), frameMode: L.frameMode })),
  };
}
