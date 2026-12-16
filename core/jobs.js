// AI 그림 작업. 이 도구는 그림을 직접 그리지 않아요.
// 부르는 AI(클로드 코드, 코덱스, agy 등)가 자기 그림 기능으로 그리도록 재료를 준비하고,
// 받은 그림을 원래 그림과 비교해 검사하고, 고른 곳에만 합쳐 넣습니다. API 키가 필요 없어요.
import { readFile, writeFile, mkdir, readdir, stat, lstat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, basename, extname, resolve } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { encodePNG } from '../server/png.js';
import { buildPrompt, FRAME_REQUESTS, cleanText } from '../server/prompt.js';
import { mockProvider } from '../server/providers/mock.js';
import { shapesKey, staticLayer } from '../web/js/layers.js';
import { polygonMask, dilate, compositeMasked, cutMasked, maskBBox, removeWhiteBackground } from '../web/js/fill.js';
import { analyzeCandidate, diffImage } from '../web/js/review.js';
import { build, projectImage, hashOf, pngDataUrl, decodeImage } from './project.js';
import { compareLayer, compareBody, cropToAlpha, seenMask } from './check.js';
import { redrawPiece } from '../web/js/redraw.js';
import { snapAnalysis } from './project.js';
import { resize, crop, hstack, checker, blank } from './raster.js';

export const FRAME_PAD = { blink: 6, mouth: 10, armUp: 64, custom: 24 }; // 화면과 같아요
export const FILL_PAD = 4;
export const LAYER_PAD = 28; // 레이어를 통째로 다시 그릴 때 관절을 닫거나 몸 뒤로 이어 그릴 여유
export const PRESET_NAMES = { blink: '눈 감음', mouth: '입 벌림', armUp: '팔 들기' };
const MAX_CANDIDATES = 4;
const MAX_REVIEW_FILES = 8; // 한 번에 검사하는 후보 수의 상한
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/** 작업 파일 옆에 AI 작업 폴더를 둡니다: tori.json → tori.jobs/ */
export const jobsDir = (projectPath) => join(dirname(resolve(projectPath)), `${basename(projectPath, extname(projectPath))}.jobs`);
const jobPath = (projectPath, id) => {
  if (!/^[a-z0-9-]{4,60}$/.test(String(id))) throw new Error('작업 번호가 맞지 않아요');
  return join(jobsDir(projectPath), id);
};

export function findLayer(project, part) {
  // 이름이 먼저예요("2"라는 이름의 부위도 있을 수 있으니). 이름에 없고 숫자면 1부터 세는 순서로 봐요(미리보기 번호와 같아요).
  let i = project.layers.findIndex((L) => L.name === String(part));
  if (i < 0 && (typeof part === 'number' || /^\d+$/.test(String(part)))) i = +part - 1;
  const L = project.layers[i];
  if (!L) throw new Error(`"${part}" 부위가 없어요. 지금 부위: ${project.layers.map((x, k) => `${k + 1}.${x.name}`).join(', ') || '없음'}`);
  return { L, i };
}

/** 작업의 마스크(1=바꿔도 됨). 같은 작업 파일과 부위 모양이면 언제 다시 계산해도 같아요. */
/** 몸을 통째로 그릴 때 검사할 곳: 몸 뒤 부위 자리(비워도 되는 곳)를 뺀 곳 */
function frontOnlyMask(project, mask) {
  const B = build(project), n = mask.length, back = new Uint8Array(n);
  for (const c of B.cuts) if (project.layers[c.li]?.z === 'back') for (let i = 0; i < n; i++) if (c.mask[i]) back[i] = 1;
  const bd = dilate(back, projectImage(project).width, projectImage(project).height, FILL_PAD + 2), out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = mask[i] && !bd[i] ? 1 : 0;
  return out;
}

function jobMask(project, job) {
  const img = projectImage(project), W = img.width, H = img.height;
  if (job.kind === 'fill') { // full: 몸 레이어를 통째로 다시 그려요(몸 뒤 부위 자리까지)
    const B = build(project), m = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) m[i] = B.region[i] || (job.full && B.behind[i]) ? 1 : 0;
    return dilate(m, W, H, FILL_PAD);
  }
  if (job.kind === 'layer') { // 지금 잘린 모양을 넉넉히 넓힌 곳 + 다각형
    const B = build(project), cut = new Uint8Array(W * H);
    for (const c of B.cuts) if (c.li === job.layerIndex) for (let i = 0; i < W * H; i++) if (c.mask[i]) cut[i] = 1;
    const m = dilate(cut, W, H, job.pad), poly = polygonMask(project.layers[job.layerIndex].shapes, W, H, 4);
    for (let i = 0; i < W * H; i++) m[i] = m[i] || poly[i] ? 1 : 0;
    return m;
  }
  return polygonMask(project.layers[job.layerIndex].shapes, W, H, job.pad);
}

/** 작업 파일이 작업을 만든 뒤 바뀌었는지 확인합니다. 바뀌었으면 엉뚱한 곳에 붙지 않게 막아요. */
function staleReason(project, job) {
  if (hashOf(project.image) !== job.imageHash) return '작업 파일의 그림이 바뀌었어요. 새로 작업을 만들어 주세요';
  if (job.kind === 'fill') return shapesKey(project.layers) === job.key ? '' : '부위 모양이 바뀌었어요. 새로 작업을 만들어 주세요';
  const L = project.layers[job.layerIndex];
  if (!L || L.name !== job.part) return `"${job.part}" 부위가 지워졌거나 순서가 바뀌었어요. 새로 작업을 만들어 주세요`;
  if (job.kind === 'layer') return shapesKey([{ ...L, redraw: false }]) === job.key ? '' : `"${job.part}" 부위 모양이 바뀌었어요. 새로 작업을 만들어 주세요`;
  return shapesKey([L]) === job.key ? '' : `"${job.part}" 부위 모양이 바뀌었어요. 새로 작업을 만들어 주세요`;
}

/** 바꿀 곳을 분홍색으로 칠한 안내 그림(흰 배경). */
function hintImage(img, mask) {
  const { width: W, height: H } = img, out = blank(W, H), d = out.data;
  for (let i = 0; i < W * H; i++) {
    const a = img.data[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) d[i * 4 + c] = img.data[i * 4 + c] * a + 255 * (1 - a);
    if (mask[i]) { d[i * 4] = d[i * 4] * 0.57 + 255 * 0.43; d[i * 4 + 1] = d[i * 4 + 1] * 0.57; d[i * 4 + 2] = d[i * 4 + 2] * 0.57 + 200 * 0.43; }
    d[i * 4 + 3] = 255;
  }
  return out;
}
const maskImage = (mask, W, H) => { const out = blank(W, H); for (let i = 0; i < W * H; i++) { const v = mask[i] ? 255 : 0; out.data.set([v, v, v, 255], i * 4); } return out; };
const onWhite = (img) => { const out = blank(img.width, img.height); for (let i = 0; i < img.width * img.height; i++) { const a = img.data[i * 4 + 3] / 255; for (let c = 0; c < 3; c++) out.data[i * 4 + c] = img.data[i * 4 + c] * a + 255 * (1 - a); out.data[i * 4 + 3] = 255; } return out; };

/** 부르는 AI에게 줄 안내문. 그림 모델에 그대로 넣을 영어 요청문도 들어 있어요. */
function instructions(job, files) {
  if (job.kind === 'layer') return layerInstructions(job, files);
  const what = job.kind === 'fill'
    ? `떼어 낸 부위(${job.parts.join(', ')}) 뒤에 가려져 있던 몸을 그려 넣은 그림`
    : `"${job.part}" 부위만 "${job.requestText}" 모습으로 바꾼 그림`;
  return [
    `# 할 일: ${what}을 ${job.n}장 만들어 주세요`,
    '',
    `- 원래 그림: ${files.input} (${job.W}×${job.H}, 투명 배경). 흰 배경판: ${files.inputWhite}`,
    `- 바꿔도 되는 곳: ${files.hint} 의 분홍색 부분 (흑백 마스크: ${files.mask}, 흰색=바꿔도 됨)`,
    `- 저장할 곳: ${files.outputs.join(', ')}`,
    '',
    '규칙',
    '1. 그림 생성(편집) 기능으로 원래 그림을 참고해서 그리세요. 같은 캐릭터, 같은 그림체, 같은 색, 같은 선 굵기여야 해요.',
    '2. 분홍색 부분만 바꾸고 나머지는 그대로 두세요. 캐릭터 위치와 크기도 그대로예요.',
    `3. PNG로 저장하세요. 크기는 ${job.W}×${job.H}가 가장 좋고, 같은 비율이면 다른 크기도 돼요. 정사각형으로 그렸다면 원래 그림을 가운데에 맞춘 상태여야 해요.`,
    '4. 배경은 투명이 가장 좋고, 안 되면 순수한 흰색으로 해 주세요 (흰 배경은 자동으로 지워요). 분홍색은 결과에 남기지 마세요.',
    '5. 그림 생성 기능이 없다면 코드(예: Python Pillow)로 원래 그림을 고쳐서 만들어도 돼요.',
    ...(job.kind === 'fill' && job.full ? [
      `   지금 몸 레이어(떼어 낸 부위를 뺀 몸만): ${files.body}. 확대 안내 그림: ${files.view} (주황=앞 부위가 덮던 곳, 파랑=뒤 부위가 있던 곳)`,
      '   - 앞 부위(주황) 자리: 부위 밑에 가려져 있던 몸을 이어 그리세요. 몸 외곽선과 무늬가 끊기지 않게 이어야 해요.',
      '   - 뒤 부위(파랑) 자리: 몸이나 다른 그림(구름 등)이 아니면 투명으로 비우세요. 뒤 부위는 따로 그려져 몸 뒤에 붙어요. 몸의 외곽선은 닫힌 선으로 남겨요.',
    ] : []),
    '6. 다 저장했으면 검사 도구를 불러 주세요(submit_layer 또는 review_job). 붙여서 움직여 본 검사 점수가 지금보다 나을 때만 쓰세요.',
    '',
    '그림 모델에 넣을 요청문 (영어):',
    job.prompt,
  ].join('\n');
}

function layerInstructions(job, files) {
  return [
    `# 할 일: "${job.part}" 레이어만 따로 깨끗하게 다시 그린 그림을 ${job.n}장 만들어 주세요`,
    '',
    `- 원래 그림: ${files.input} (${job.W}×${job.H}, 투명 배경). 흰 배경판: ${files.inputWhite}`,
    `- 지금 잘려 나가는 "${job.part}" 조각: ${files.part} (흰 배경판: ${files.partWhite}). 여기 묻은 이웃 선 토막과 거친 가장자리를 없애는 게 목표예요`,
    `- 그려도 되는 곳: ${files.hint} 의 분홍색 부분 (흑백 마스크: ${files.mask})`,
    `- 움직이는 동안 한 번이라도 보이는 곳: ${files.seen} (흰색). 여기는 꼭 깨끗하게 이어 그려야 해요. 확대 안내 그림: ${files.view} (초록=보이는 곳, 분홍=그려도 되지만 보이지 않는 곳, 십자=돌림축)`,
    `- 선 굵기 약 ${job.kit ? job.kit.line : '?'}px, 선 색 ${job.kit ? job.kit.lineColor : '?'}. 부위 자리 ${job.kit ? JSON.stringify(job.kit.box) : ''} (x0,y0,x1,y1), 돌림축 ${job.kit ? JSON.stringify(job.kit.pivot) : ''}`,
    `- 저장할 곳: ${files.outputs.join(', ')} (또는 submit_layer에 그림 경로를 넘기면 알아서 넣고 검사해요)`,
    '',
    '규칙',
    `1. "${job.part}" 부위 하나만 그리세요. 몸, 얼굴, 다른 부위, 배경은 모두 투명이어야 해요. 원래 그림과 같은 자리, 같은 크기, 같은 그림체, 같은 색, 같은 선 굵기예요.`,
    '2. 한 덩어리로 닫힌 깨끗한 외곽선으로 그리세요. 선 토막, 점, 다른 부위의 선이 붙어 있으면 안 돼요.',
    job.back
      ? '3. 이 부위는 몸 뒤에 있어요. 몸에 가려진 부분도 분홍색 안에서 자연스럽게 이어 그려 주세요. 가만히 있을 때는 가려지고 움직일 때만 보여요.'
      : '3. 이 부위는 몸 앞에 있어요. 보이는 모양은 원래 그림 그대로 두고, 몸과 이어지는 관절 쪽 잘린 끝만 분홍색 안에서 둥글게 닫아 주세요.',
    `4. PNG로 저장하세요. 크기는 ${job.W}×${job.H}가 가장 좋고, 같은 비율이면 다른 크기도 돼요.`,
    '5. 배경은 투명이어야 해요. 안 되면 순수한 흰색으로 해 주세요(자동으로 지워요).',
    '6. 그림 생성 기능이 없다면 코드(예: Python Pillow)로 조각 그림을 다듬어 만들어도 돼요.',
    '7. 다 저장했으면 검사 도구를 불러 주세요. 도구가 원래 그림과 겹쳐 보고, 움직임 프레임을 다시 그려 지금보다 깨끗해졌는지 비교한 뒤에만 쓰게 해요.',
    '',
    '그림 모델에 넣을 요청문 (영어):',
    job.prompt,
  ].join('\n');
}

/** 부르는 AI가 레이어를 그릴 때 참고할 숫자: 자리, 돌림축, 선 굵기와 색, 부위의 주요 색 */
function layerKit(project, li, mask) {
  const img = projectImage(project), W = img.width, H = img.height, L = project.layers[li], B = build(project), d = img.data;
  const cut = new Uint8Array(W * H); for (const c of B.cuts) if (c.li === li) for (let i = 0; i < W * H; i++) if (c.mask[i]) cut[i] = 1;
  const bb = maskBBox(cut, W, H), dark = [], counts = new Map();
  for (let i = 0; i < W * H; i++) {
    if (!cut[i] || d[i * 4 + 3] < 200) continue;
    const l = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2];
    if (l < 95) dark.push([d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]);
    else { const k = ((d[i * 4] >> 4) << 8) | ((d[i * 4 + 1] >> 4) << 4) | (d[i * 4 + 2] >> 4); counts.set(k, (counts.get(k) || 0) + 1); }
  }
  const med = (a, k) => a.map((x) => x[k]).sort((p, q) => p - q)[a.length >> 1] || 0;
  const hex = (c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  const colors = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => hex([((k >> 8) & 15) * 16 + 8, ((k >> 4) & 15) * 16 + 8, (k & 15) * 16 + 8]));
  return { box: bb, pivot: L.pivot, z: L.z, motion: L.motion, line: Math.max(2, snapAnalysis(project).line || 3), lineColor: dark.length ? hex([med(dark, 0), med(dark, 1), med(dark, 2)]) : '#000000', colors, allowedBox: maskBBox(mask, W, H) };
}

/** 확대 안내 그림: 흰 바탕 원래 그림, 그려도 되는 곳 분홍, 움직이며 보이는 곳 초록 테두리, 돌림축 십자 */
function layerView(img, allowed, seen, pivot) {
  const W = img.width, H = img.height, out = onWhite(img), d = out.data;
  for (let i = 0; i < W * H; i++) {
    const x = i % W, y = (i - x) / W;
    const edge = seen[i] && ((x > 0 && !seen[i - 1]) || (x < W - 1 && !seen[i + 1]) || (y > 0 && !seen[i - W]) || (y < H - 1 && !seen[i + W]));
    if (edge) { d.set([20, 190, 90, 255], i * 4); continue; }
    if (allowed[i] && !seen[i]) { d[i * 4] = d[i * 4] * 0.6 + 255 * 0.4; d[i * 4 + 1] *= 0.6; d[i * 4 + 2] = d[i * 4 + 2] * 0.6 + 200 * 0.4; }
  }
  const [px, py] = pivot.map(Math.round);
  for (let k = -8; k <= 8; k++) for (const [x, y] of [[px + k, py], [px, py + k]]) if (x >= 0 && y >= 0 && x < W && y < H) d.set([230, 30, 30, 255], (y * W + x) * 4);
  const bb = maskBBox(allowed, W, H); if (!bb) return out;
  const m = 10, x0 = Math.max(0, bb[0] - m), y0 = Math.max(0, bb[1] - m), cw = Math.min(W, bb[2] + m) - x0, ch = Math.min(H, bb[3] + m) - y0, z = Math.min(4, 600 / Math.max(cw, ch));
  return resize(crop(out, x0, y0, cw, ch), Math.round(cw * z), Math.round(ch * z));
}

/** 몸 레이어 안내 그림: 지금 몸 그림(체크무늬 바탕), 앞 부위 자리 주황, 뒤 부위 자리 파랑 테두리 */
function bodyView(base, region, behind) {
  const W = base.width, H = base.height, out = checker(base), d = out.data;
  for (let i = 0; i < W * H; i++) {
    if (region[i]) { d[i * 4] = d[i * 4] * 0.6 + 255 * 0.4; d[i * 4 + 1] = d[i * 4 + 1] * 0.6 + 150 * 0.4; d[i * 4 + 2] *= 0.6; }
    else if (behind[i]) { d[i * 4] *= 0.6; d[i * 4 + 1] = d[i * 4 + 1] * 0.6 + 120 * 0.4; d[i * 4 + 2] = d[i * 4 + 2] * 0.6 + 255 * 0.4; }
  }
  return out;
}

/** 레이어의 지금 조각을 원래 그림 크기 판에 올린 그림(투명 배경). */
function partImage(project, li) {
  const B = build(project), img = projectImage(project), W = img.width, H = img.height, out = blank(W, H);
  for (const c of B.cuts) if (c.li === li) for (let i = 0; i < W * H; i++) if (c.mask[i]) out.data.set(img.data.subarray(i * 4, i * 4 + 4), i * 4);
  return out;
}

/**
 * 새 AI 작업 만들기. kind: 'frame'(고른 부위의 새 모습) 또는 'fill'(떼어 낸 부위 뒤 몸 채우기).
 * change: 'blink' | 'mouth' | 'armUp' | 자유 글. 재료 파일을 쓰고 작업 정보를 돌려줍니다.
 */
export async function startJob(projectPath, project, { kind = 'frame', part, change, name, candidates = 2 } = {}) {
  if (!['frame', 'fill', 'layer'].includes(kind)) throw new Error("kind는 'frame', 'fill', 'layer' 중 하나예요");
  if (!project.layers.length) throw new Error('먼저 부위를 정해 주세요');
  const n = Math.max(1, Math.min(MAX_CANDIDATES, Math.round(+candidates || 2)));
  const img = projectImage(project), W = img.width, H = img.height;
  let job;
  if (kind === 'frame') {
    const { L, i } = findLayer(project, part);
    const req = String(change || '').trim();
    if (!req) throw new Error("바꿀 모습(change)을 알려 주세요. 예: 'blink', 'mouth', 'armUp' 또는 '혀를 내민 모습'");
    const preset = Object.hasOwn(FRAME_REQUESTS, req) ? req : 'custom';
    const requestText = preset === 'custom' ? cleanText(req) : PRESET_NAMES[preset];
    job = {
      kind, part: L.name, layerIndex: i, preset, request: preset === 'custom' ? cleanText(req) : preset, requestText,
      name: cleanText(name || (preset === 'custom' ? requestText.slice(0, 12) : PRESET_NAMES[preset]), 30) || '새 프레임',
      pad: FRAME_PAD[preset], key: shapesKey([L]), parts: [L.name],
    };
  } else if (kind === 'layer') {
    const { L, i } = findLayer(project, part);
    if (staticLayer(L)) throw new Error(`"${L.name}"는 움직이지 않는 부위라 몸 그림에 그대로 남아요. 움직임을 정한 부위를 골라 주세요`);
    job = { kind, part: L.name, layerIndex: i, preset: 'layer', request: '', requestText: '레이어 다시 그리기', name: '레이어 다시 그리기', pad: LAYER_PAD, back: L.z === 'back', key: shapesKey([{ ...L, redraw: false }]), parts: [L.name] };
  } else {
    job = { kind, part: null, layerIndex: -1, preset: 'fill', request: '', requestText: '', name: '몸 채우기', pad: FILL_PAD, key: shapesKey(project.layers), parts: project.layers.map((L) => L.name), full: true };
  }
  const id = `${kind}-${new Date().toISOString().replace(/\D/g, '').slice(2, 14)}-${randomBytes(2).toString('hex')}`;
  Object.assign(job, { app: 'motion-workshop-job', v: 1, id, W, H, n, imageHash: hashOf(project.image), created: new Date().toISOString() });
  job.prompt = buildPrompt({ kind: job.kind, request: job.request, parts: job.parts, back: job.back });
  const dir = jobPath(projectPath, id), mask = jobMask(project, job);
  if (!mask.some((v) => v)) throw new Error('바꿀 곳이 비어 있어요. 부위 모양을 확인해 주세요');
  await mkdir(dir, { recursive: true });
  const files = {
    input: join(dir, 'input.png'), inputWhite: join(dir, 'input-white.png'), hint: join(dir, 'hint.png'), mask: join(dir, 'mask.png'),
    prompt: join(dir, 'prompt.txt'), outputs: [...Array(n)].map((_, k) => join(dir, `cand-${k + 1}.png`)),
  };
  if (kind === 'layer') {
    files.part = join(dir, 'part.png'); files.partWhite = join(dir, 'part-white.png'); files.seen = join(dir, 'seen.png'); files.view = join(dir, 'view.png');
    const pi = partImage(project, job.layerIndex), seen = seenMask(project, job.layerIndex, mask, { frames: 12 });
    job.kit = layerKit(project, job.layerIndex, mask);
    await writeFile(files.part, encodePNG(pi)); await writeFile(files.partWhite, encodePNG(onWhite(pi)));
    await writeFile(files.seen, encodePNG(maskImage(seen, W, H)));
    await writeFile(files.view, encodePNG(layerView(img, mask, seen, project.layers[job.layerIndex].pivot)));
  }
  if (kind === 'fill') {
    const B = build(project);
    files.body = join(dir, 'body.png'); files.view = join(dir, 'view.png');
    await writeFile(files.body, encodePNG(B.base));
    await writeFile(files.view, encodePNG(bodyView(B.base, B.region, B.behind)));
  }
  await writeFile(files.input, encodePNG(img));
  await writeFile(files.inputWhite, encodePNG(onWhite(img)));
  await writeFile(files.hint, encodePNG(hintImage(img, mask)));
  await writeFile(files.mask, encodePNG(maskImage(mask, W, H)));
  const text = instructions(job, files);
  await writeFile(files.prompt, `${text}\n`);
  await writeFile(join(dir, 'job.json'), JSON.stringify(job, null, 2));
  return { job, dir, files, instructions: text };
}

export async function loadJob(projectPath, id) {
  const dir = jobPath(projectPath, id);
  let job; try { job = JSON.parse(await readFile(join(dir, 'job.json'), 'utf8')); } catch { throw new Error(`작업 ${id}을 찾지 못했어요`); }
  if (job.app !== 'motion-workshop-job') throw new Error('작업 파일이 아니에요');
  return { job, dir };
}

/** 연습용: 가짜 생성기로 후보를 만들어 넣어요 (좋은 후보와 엉뚱한 후보를 번갈아). 키 없이 과정 전체를 시험할 때. */
export async function mockCandidates(projectPath, project, id) {
  const { job, dir } = await loadJob(projectPath, id), img = projectImage(project), W = img.width, H = img.height, mask = jobMask(project, job);
  if (job.kind === 'layer') return mockLayer(project, job, dir, img);
  const m = blank(W, H); for (let i = 0; i < W * H; i++) m.data.set([0, 0, 0, mask[i] ? 0 : 255], i * 4);
  const out = await mockProvider.generate({ image: pngDataUrl(img), mask: pngDataUrl(m), kind: job.kind, n: job.n });
  const files = [];
  for (const [k, url] of out.entries()) { const f = join(dir, `cand-${k + 1}.png`); await writeFile(f, Buffer.from(url.split(',')[1], 'base64')); files.push(f); }
  return files;
}

/** 연습용 레이어 후보: 홀수 번째는 자동으로 다듬은 조각, 짝수 번째는 몸까지 통째로 그린 엉뚱한 그림이에요. */
async function mockLayer(project, job, dir, img) {
  const W = img.width, H = img.height, B = build(project), files = [];
  for (let k = 0; k < job.n; k++) {
    const out = blank(W, H);
    if (k % 2 === 1) out.data.set(img.data);
    else for (const c of B.cuts) if (c.li === job.layerIndex) {
      const re = redrawPiece(img.data, snapAnalysis(project), c.mask, c.box, { smooth: 1, seam: 'keep' });
      for (let y = 0; y < re.img.height; y++) for (let x = 0; x < re.img.width; x++) {
        const gx = re.x + x, gy = re.y + y; if (gx < 0 || gy < 0 || gx >= W || gy >= H) continue;
        const s = (y * re.img.width + x) * 4, d = (gy * W + gx) * 4;
        if (re.img.data[s + 3] > out.data[d + 3]) out.data.set(re.img.data.subarray(s, s + 4), d);
      }
    }
    const f = join(dir, `cand-${k + 1}.png`); await writeFile(f, encodePNG(out)); files.push(f);
  }
  return files;
}

/** 후보 파일 목록 (cand-1.png, cand-2.png …). */
async function candidateFiles(dir) {
  const names = (await readdir(dir)).filter((f) => /^cand-[1-9]\d?\.png$/.test(f)).sort((a, b) => parseInt(a.slice(5), 10) - parseInt(b.slice(5), 10));
  const files = [];
  for (const f of names) {
    const full = join(dir, f), st = await lstat(full);
    if (st.isFile()) files.push(full); // 바로가기(심볼릭 링크)는 다른 곳의 파일일 수 있어 건너뛰어요
    if (files.length >= MAX_REVIEW_FILES) break;
  }
  return files;
}

/** 받은 그림을 원래 그림 자리에 맞춥니다. 비율이 같으면 크기만, 정사각형 등이면 가운데에 맞춘 것으로 보고 잘라 내요. */
export function alignCandidate(cand, W, H) {
  const k = Math.min(cand.width / W, cand.height / H), w = W * k, h = H * k;
  const sx = (cand.width - w) / 2, sy = (cand.height - h) / 2;
  const ra = cand.width / cand.height; // 비율은 로그로 비교해야 가로로 긴 그림과 세로로 긴 그림에 똑같이 엄격해요
  if (Math.abs(Math.log(ra / (W / H))) > 0.02 && Math.abs(Math.log(ra)) > 0.02) {
    throw new Error(`후보 크기(${cand.width}×${cand.height})가 원래 그림(${W}×${H})과 비율이 달라요. 같은 비율이나 정사각형으로 저장해 주세요`);
  }
  if (cand.width === W && cand.height === H) return cand;
  return resize(cand, W, H, { sx, sy, sw: w, sh: h });
}

/** 사람과 AI가 볼 비교 그림: [원래 | 합친 결과 | 달라진 곳], 아래에 바꾼 곳 확대. */
function compareImage(orig, comp, diff, mask, W, H) {
  const k = Math.min(1, 320 / Math.max(W, H)), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
  const im = (d) => ({ width: W, height: H, data: d });
  const top = hstack([checker(resize(im(orig), w, h)), checker(resize(im(comp), w, h)), resize(im(diff), w, h)]);
  const bb = maskBBox(mask, W, H); if (!bb) return top;
  const m = 12, x0 = Math.max(0, bb[0] - m), y0 = Math.max(0, bb[1] - m), x1 = Math.min(W, bb[2] + m), y1 = Math.min(H, bb[3] + m);
  const cw = x1 - x0, ch = y1 - y0, z = Math.min(4, 300 / Math.max(cw, ch)), zw = Math.max(1, Math.round(cw * z)), zh = Math.max(1, Math.round(ch * z));
  const zoom = (d) => checker(resize(crop(im(d), x0, y0, cw, ch), zw, zh));
  const bottom = hstack([zoom(orig), zoom(comp)]);
  const out = blank(Math.max(top.width, bottom.width), top.height + 8 + bottom.height);
  out.data.fill(255);
  const paste = (src, oy) => { for (let y = 0; y < src.height; y++) out.data.set(src.data.subarray(y * src.width * 4, (y + 1) * src.width * 4), ((oy + y) * out.width) * 4); };
  paste(top, 0); paste(bottom, top.height + 8);
  return out;
}

/**
 * 후보 검사. 원래 그림과 비교해 점수와 판정(pass/warn/fail)을 매기고, 비교 그림을 만들어요.
 * 결과는 job.json에도 적어 두어 채택할 때 다시 확인합니다.
 */
export async function reviewJob(projectPath, project, id, { only } = {}) {
  const { job, dir } = await loadJob(projectPath, id);
  const why = staleReason(project, job); if (why) throw new Error(why);
  const files = only ? [join(dir, `cand-${+only}.png`)].filter((f) => existsSync(f)) : await candidateFiles(dir);
  if (!files.length) throw new Error(`후보 그림이 아직 없어요. ${join(dir, 'cand-1.png')} 처럼 저장해 주세요`);
  const img = projectImage(project), { width: W, height: H } = img, orig = img.data, mask = jobMask(project, job), results = [];
  for (const f of files) {
    const index = parseInt(basename(f).slice(5), 10);
    try {
      const raw = decodeImage(await readFile(f), `후보 ${index}`);
      const al = alignCandidate(raw, W, H), cand = new Uint8ClampedArray(al.data);
      const whiteRemoved = removeWhiteBackground(cand, W, H, { onlyIfOpaque: true });
      const alignedPng = encodePNG({ width: W, height: H, data: cand });
      if (job.kind === 'layer') { // 원래 그림과 겹쳐 보고, 붙여서 움직여 본 뒤 지금보다 나은지 비교해요
        const r = compareLayer(project, job.layerIndex, cand, mask);
        await writeFile(join(dir, `cand-${index}.aligned.png`), alignedPng);
        const cmp = join(dir, `cand-${index}.compare.png`);
        await writeFile(cmp, encodePNG(r.sheet));
        results.push({ index, file: f, verdict: r.verdict, score: r.score, issues: r.issues.map((x) => `${x.level === 'fail' ? '실패' : '주의'}: ${x.msg}`), metrics: Object.fromEntries(Object.entries(r.metrics).map(([k, v]) => [k, +(+v).toFixed(4)])), whiteBackgroundRemoved: whiteRemoved > 0, compare: cmp, mtime: (await stat(f)).mtimeMs, aligned: sha(alignedPng) });
        continue;
      }
      // 몸을 통째로 그린 경우(full): 지금 몸 레이어와 견줘요. 뒤 부위 자리는 비우는 게 맞아서 검사에서 빼요.
      const full = job.kind === 'fill' && job.full;
      const r = analyzeCandidate({ orig: full ? build(project).base.data : orig, cand, mask: full ? frontOnlyMask(project, mask) : mask, W, H, kind: job.kind });
      const comp = compositeMasked(orig, cand, mask, W, H);
      let motion = null;
      if (job.kind === 'fill') { // 몸 레이어로 끼워 움직여 보고 지금과 비교해요
        const b = compareBody(project, comp, { full: !!job.full });
        motion = join(dir, `cand-${index}.motion.png`);
        await writeFile(motion, encodePNG(b.sheet));
        Object.assign(r.metrics, { scoreBefore: b.before.score, scoreAfter: b.after.score, bodyBefore: b.before.body.score, bodyAfter: b.after.body.score });
        if (b.after.score > b.before.score) { r.issues.push({ level: 'warn', msg: `움직임 검사 점수가 나빠져요(${b.before.score} → ${b.after.score}, 낮을수록 좋아요)` }); if (r.verdict === 'pass') r.verdict = 'warn'; }
      }
      await writeFile(join(dir, `cand-${index}.aligned.png`), alignedPng);
      await writeFile(join(dir, `cand-${index}.result.png`), encodePNG({ width: W, height: H, data: comp }));
      const cmp = join(dir, `cand-${index}.compare.png`);
      await writeFile(cmp, encodePNG(compareImage(orig, comp, diffImage(orig, cand, mask, W, H), mask, W, H)));
      results.push({ index, file: f, verdict: r.verdict, score: r.score, issues: r.issues.map((x) => `${x.level === 'fail' ? '실패' : '주의'}: ${x.msg}`), metrics: Object.fromEntries(Object.entries(r.metrics).map(([k, v]) => [k, +v.toFixed(4)])), whiteBackgroundRemoved: whiteRemoved > 0, compare: cmp, ...(motion ? { motion } : {}), mtime: (await stat(f)).mtimeMs, aligned: sha(alignedPng) });
    } catch (e) {
      results.push({ index, file: f, verdict: 'fail', score: 0, issues: [`실패: ${e.message}`], error: true });
    }
  }
  const fresh = results.map(({ index, verdict, score, mtime, aligned }) => ({ index, verdict, score, mtime, aligned }));
  job.reviews = only ? [...(job.reviews || []).filter((r) => !fresh.some((x) => x.index === r.index)), ...fresh].sort((a, b) => a.index - b.index) : fresh;
  job.reviewedAt = new Date().toISOString();
  await writeFile(join(dir, 'job.json'), JSON.stringify(job, null, 2));
  const best = results.filter((r) => r.verdict !== 'fail').sort((a, b) => (a.verdict === 'pass' ? 0 : 1) - (b.verdict === 'pass' ? 0 : 1) || b.score - a.score)[0];
  return { job, results, best: best ? best.index : null };
}

/**
 * 후보 채택. 검사를 거친 후보만, 판정이 fail이면 force, warn이면 acceptWarnings가 있어야 해요.
 * 검사 뒤에 후보 파일이 바뀌었으면 다시 검사하라고 해요.
 */
export async function adoptCandidate(projectPath, project, id, index, { acceptWarnings = false, force = false } = {}) {
  const { job, dir } = await loadJob(projectPath, id);
  const why = staleReason(project, job); if (why) throw new Error(why);
  const rv = (job.reviews || []).find((r) => r.index === +index);
  if (!rv) throw new Error(`후보 ${index}는 아직 검사하지 않았어요. 먼저 검사해 주세요`);
  const f = join(dir, `cand-${+index}.png`);
  if (!existsSync(f) || (await stat(f)).mtimeMs !== rv.mtime) throw new Error(`후보 ${index} 파일이 검사 뒤에 바뀌었어요. 다시 검사해 주세요`);
  if (rv.verdict === 'fail' && !force) throw new Error(`후보 ${index}는 검사에서 걸러졌어요(${rv.score}점). 정말 쓰려면 force를 켜 주세요`);
  if (rv.verdict === 'warn' && !acceptWarnings && !force) throw new Error(`후보 ${index}에는 주의할 점이 있어요(${rv.score}점). 비교 그림을 보고 괜찮으면 acceptWarnings를 켜 주세요`);
  const img = projectImage(project), { width: W, height: H } = img, mask = jobMask(project, job);
  const alignedBuf = await readFile(join(dir, `cand-${+index}.aligned.png`));
  if (rv.aligned && sha(alignedBuf) !== rv.aligned) throw new Error(`후보 ${index}의 맞춘 그림이 검사 뒤에 바뀌었어요. 다시 검사해 주세요`);
  const al = decodeImage(alignedBuf, '후보');
  if (job.kind === 'fill') {
    const comp = compositeMasked(img.data, al.data, mask, W, H);
    project.baseFill = pngDataUrl({ width: W, height: H, data: comp }); project.baseFillKey = job.full ? `full:${job.key}` : job.key;
    delete project._built;
    return { kind: 'fill', message: 'AI로 메운 몸 그림을 쓰기로 했어요. 부위 모양을 바꾸면 기본 메우기로 돌아가요' };
  }
  const L = project.layers[job.layerIndex];
  if (job.kind === 'layer') {
    const keep = new Uint8ClampedArray(al.data); for (let i = 0; i < W * H; i++) if (!mask[i]) keep[i * 4 + 3] = 0; // 그려도 되는 곳 밖은 버려요
    const piece = cropToAlpha(keep, W, H);
    if (!piece) throw new Error(`후보 ${index}가 비어 있어요`);
    L.sprite = { png: pngDataUrl(piece.img), x: piece.x, y: piece.y, key: job.key, from: job.id };
    L.redraw = false;
    delete project._built;
    return { kind: 'layer', part: L.name, message: `"${L.name}" 레이어를 새로 그린 그림으로 바꿨어요. 부위 모양을 바꾸면 다시 잘라 낸 조각으로 돌아가요` };
  }
  if ((L.frames || []).length >= 8) throw new Error('한 부위에 프레임은 8개까지예요');
  const cut = cutMasked(al.data, mask, W, H), bb = maskBBox(mask, W, H);
  const piece = crop({ width: W, height: H, data: cut }, bb[0], bb[1], bb[2] - bb[0], bb[3] - bb[1]);
  L.frames = L.frames || [];
  const png = pngDataUrl(piece);
  if (L.frames.some((f) => f.png === png)) throw new Error(`후보 ${index}는 "${L.name}"에 이미 들어가 있어요`);
  L.frames.push({ name: job.name, png, x: bb[0], y: bb[1], prompt: job.request });
  let motionNote = '';
  if (L.motion === 'blink') { L.motion = 'none'; L.frameMode = 'flash'; motionNote = ' 깜빡 움직임 대신 이 프레임으로 깜빡이게 바꿨어요.'; }
  delete project._built;
  return { kind: 'frame', part: L.name, frame: job.name, frames: L.frames.length, message: `"${L.name}"에 "${job.name}" 프레임을 넣었어요.${motionNote}` };
}

/** 작업 목록과 상태. */
export async function listJobs(projectPath) {
  const root = jobsDir(projectPath);
  if (!existsSync(root)) return [];
  const out = [];
  for (const id of (await readdir(root)).sort()) {
    try {
      const { job, dir } = await loadJob(projectPath, id);
      out.push({ id, kind: job.kind, part: job.part, change: job.requestText || job.name, candidates: (await candidateFiles(dir)).length, wanted: job.n, reviewed: (job.reviews || []).map((r) => `${r.index}:${r.verdict}(${r.score})`).join(' ') || null, created: job.created });
    } catch { /* 망가진 폴더는 건너뜁니다 */ }
  }
  return out;
}

/** 부르는 AI가 그린 그림을 작업의 다음 후보(cand-N.png)로 넣어요. x, y를 주면 작은 그림을 그 자리에 놓아요. */
export async function addCandidate(projectPath, project, id, png, { x, y } = {}) {
  const { job, dir } = await loadJob(projectPath, id);
  const why = staleReason(project, job); if (why) throw new Error(why);
  const img = projectImage(project), W = img.width, H = img.height;
  let raw = decodeImage(png, '그린 그림');
  if (x !== undefined || y !== undefined) {
    const out = blank(W, H), ox = Math.round(+x || 0), oy = Math.round(+y || 0);
    for (let yy = 0; yy < raw.height; yy++) for (let xx = 0; xx < raw.width; xx++) {
      const gx = ox + xx, gy = oy + yy; if (gx < 0 || gy < 0 || gx >= W || gy >= H) continue;
      out.data.set(raw.data.subarray((yy * raw.width + xx) * 4, (yy * raw.width + xx) * 4 + 4), (gy * W + gx) * 4);
    }
    raw = out;
  }
  const used = (await readdir(dir)).map((f) => /^cand-(\d+)\.png$/.exec(f)).filter(Boolean).map((m) => +m[1]);
  const index = (used.length ? Math.max(...used) : 0) + 1;
  if (index > 99) throw new Error('후보가 너무 많아요. 새 작업을 만들어 주세요');
  const file = join(dir, `cand-${index}.png`);
  await writeFile(file, encodePNG(raw));
  return { index, file };
}

/** 이 부위(또는 몸)의 아직 쓸 수 있는 가장 새 작업 번호. 없으면 null. */
export async function openJobFor(projectPath, project, kind, part) {
  for (const j of (await listJobs(projectPath)).reverse()) {
    if (j.kind !== kind || (kind === 'layer' && j.part !== part)) continue;
    try { const { job } = await loadJob(projectPath, j.id); if (!staleReason(project, job)) return j.id; } catch { /* 건너뜀 */ }
  }
  return null;
}
