// CLI와 MCP 서버가 함께 쓰는 높은 단계 기능. 함수마다 { text, data, images } 를 돌려줘요.
//  - text: 사람과 AI가 읽을 짧은 한국어 설명
//  - data: 기계가 읽을 결과
//  - images: 보여 줄 PNG 파일 경로 (MCP에서는 그림으로 함께 보내요)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, dirname, join, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePNG } from '../server/png.js';
import { MOTIONS, WHOLE_MOTIONS } from '../web/js/motion.js';
import { newProject, loadProject, saveProject, readImage, setParts, removeParts, summary, projectImage, renderSized, build } from './project.js';
import { startJob, reviewJob, adoptCandidate, mockCandidates, listJobs, loadJob } from './jobs.js';
import { exportAnimation, FORMATS } from './export.js';
import { checkProject, refineProject, checkSheet } from './check.js';
import { checker, grid, line, disc, text as drawText, fillRect, hstack, clone, resize, blank } from './raster.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SAMPLES = ['tori'];
export const MOTION_LIST = MOTIONS.map(([id]) => id);
export const WHOLE_LIST = WHOLE_MOTIONS.slice();
export const MOTION_HELP = MOTIONS.map(([id, ko]) => `${id}(${ko})`).join(', ');
export const WHOLE_HELP = WHOLE_MOTIONS.join(', ');

/** 상대 경로는 MW_WORKDIR(없으면 지금 폴더) 기준으로 풀어요. */
export const workdir = () => process.env.MW_WORKDIR || process.cwd();
export const resolvePath = (p) => {
  if (typeof p !== 'string' || !p.trim()) throw new Error('경로가 비어 있어요');
  let s = p.trim();
  if (s === '~' || s.startsWith('~/')) { // 셸이 아니라서 ~를 직접 풀어요
    const home = process.env.HOME || process.env.USERPROFILE;
    if (!home) throw new Error('~ 경로를 풀 수 없어요. 전체 경로로 적어 주세요');
    s = join(home, s.slice(1));
  } else if (s.startsWith('~')) throw new Error('~사용자 형식의 경로는 쓸 수 없어요. 전체 경로로 적어 주세요');
  return resolve(workdir(), s);
};
/** 내보낼 파일 경로: 확장자를 맞추고, 작업 파일을 덮어쓰지 않게 막아요. */
function outPath(out, ext, projectFile) {
  const file = resolvePath(out);
  if (ext && extname(file).toLowerCase() !== ext) throw new Error(`저장할 파일 이름은 ${ext}로 끝나야 해요 (받은 이름: ${basename(file)})`);
  if (!ext && extname(file).toLowerCase() === '.json') throw new Error('프레임 폴더 이름이 .json으로 끝나면 안 돼요');
  if (file === projectFile) throw new Error('작업 파일 자리에는 저장할 수 없어요. 다른 이름을 골라 주세요');
  return file;
}
function projectPath(p) {
  const path = resolvePath(p);
  if (extname(path).toLowerCase() !== '.json') throw new Error('작업 파일 이름은 .json으로 끝나야 해요 (예: tiger.json)');
  return path;
}
async function open(p) { const path = projectPath(p); return { path, project: await loadProject(path) }; }

/* ---------- 작업 만들기와 상태 ---------- */

export async function create({ project, image, sample, name, removeWhite = true, overwrite = false } = {}) {
  const path = projectPath(project);
  if (existsSync(path) && !overwrite) throw new Error(`${basename(path)} 파일이 이미 있어요. 덮어쓰려면 overwrite를 켜 주세요`);
  let p, removed = 0, notes = [];
  if (sample) {
    if (!SAMPLES.includes(sample)) throw new Error(`샘플은 ${SAMPLES.join(', ')} 중 하나예요`);
    const preset = JSON.parse(await readFile(join(ROOT, 'web/samples/presets.json'), 'utf8'))[sample];
    p = newProject(await readImage(join(ROOT, 'web', preset.image)), { name: name || preset.name }).project;
    notes = setParts(p, preset.layers, { replace: true, whole: preset.whole });
  } else {
    if (!image) throw new Error('image(캐릭터 PNG 경로) 또는 sample을 주세요');
    const res = newProject(await readImage(resolvePath(image), '캐릭터 그림'), { name: name || basename(image, extname(image)), removeWhite });
    p = res.project; removed = res.removedWhite;
  }
  await saveProject(path, p);
  const img = projectImage(p);
  return {
    text: [`작업 파일을 만들었어요: ${path} (${img.width}×${img.height})`,
      removed ? `흰 배경 ${removed}픽셀을 투명하게 지웠어요.` : '',
      ...notes,
      p.layers.length ? `부위 ${p.layers.length}개가 이미 정해져 있어요.` : '다음: 미리보기(parts)로 좌표 눈금을 보고 움직일 부위를 정하세요.'].filter(Boolean).join('\n'),
    data: { project: path, ...summary(p) },
  };
}

export async function status({ project } = {}) {
  const { path, project: p } = await open(project);
  const jobs = await listJobs(path), s = summary(p);
  const lines = [`${s.name} (${s.size.join('×')}), 한 바퀴 ${s.loopSeconds}초, 몸 전체: ${s.whole.motion}`,
    s.usesAiBody ? '떼어 낸 부위 뒤 몸: AI로 메운 그림' : '떼어 낸 부위 뒤 몸: 기본 메우기',
    ...s.parts.map((L, i) => `${i + 1}. ${L.name}: ${L.motion} (세기 ${L.amt}, 빠르기 ${L.speed}, 축 ${L.pivot.join(',')}, ${L.z === 'back' ? '몸 뒤' : '몸 앞'}${L.cut === 'polygon' ? ', 다각형 그대로 자름' : ''})${L.frames.length ? `, AI 프레임 ${L.frames.join(', ')} [${L.frameMode}]` : ''}`),
    jobs.length ? `AI 작업 ${jobs.length}개: ${jobs.map((j) => `${j.id} ${j.change} 후보 ${j.candidates}/${j.wanted}${j.reviewed ? ` 검사 ${j.reviewed}` : ''}`).join(' | ')}` : ''];
  return { text: lines.filter(Boolean).join('\n'), data: { project: path, ...s, jobs } };
}

/* ---------- 부위 ---------- */

export async function parts({ project, parts: list = [], replace = false, remove = [], whole, loop } = {}) {
  const { path, project: p } = await open(project);
  const notes = [];
  if (remove && remove.length) notes.push(`부위 ${removeParts(p, remove)}개를 지웠어요`);
  if (list.length || whole !== undefined || loop !== undefined) notes.push(...setParts(p, list, { replace, whole, loop }));
  await saveProject(path, p);
  const s = summary(p);
  return {
    text: [`부위 ${s.parts.length}개: ${s.parts.map((L) => `${L.name}(${L.motion})`).join(', ') || '없음'}`, ...notes, '미리보기(parts)로 모양이 맞는지 꼭 확인해 주세요.'].join('\n'),
    data: { project: path, notes, ...s },
  };
}

/** 프레임 지우기: frame은 이름, 번호(1부터) 또는 'all'. */
export async function removeFrame({ project, part, frame = 'all' } = {}) {
  const { path, project: p } = await open(project);
  const L = p.layers.find((x) => x.name === part);
  if (!L) throw new Error(`"${part}" 부위가 없어요`);
  const before = L.frames.length;
  if (frame === 'all') L.frames = [];
  else L.frames = L.frames.filter((f, i) => !(f.name === frame || String(i + 1) === String(frame)));
  const n = before - L.frames.length;
  if (!n) throw new Error(`"${part}"에 "${frame}" 프레임이 없어요`);
  delete p._built;
  await saveProject(path, p);
  const hint = !L.frames.length && L.motion === 'none' ? `\n"${part}"은 지금 움직이지 않아요. 깜빡이게 하려면 set_parts로 motion을 blink로 바꾸세요` : '';
  return { text: `"${part}"에서 프레임 ${n}개를 지웠어요${hint}`, data: { project: path, frames: L.frames.map((f) => f.name) } };
}

/* ---------- 미리보기 ---------- */

const PALETTE = [[230, 60, 90], [40, 120, 230], [20, 160, 90], [240, 140, 20], [150, 70, 210], [0, 170, 190], [200, 60, 170], [110, 130, 30], [220, 90, 40], [60, 80, 160], [180, 120, 60], [90, 160, 160]];

/** 부위 미리보기: 실제로 잘려 나가는 픽셀을 색으로 칠하고 테두리를 그려요. 가는 선은 사람이 준 다각형이에요. */
function partsOverlay(p) {
  const img = projectImage(p), W = img.width, out = checker(clone(img)), d = out.data, B = build(p);
  grid(out, W > 700 ? 100 : 50);
  for (const c of B.cuts) {
    const col = PALETTE[c.li % PALETTE.length], [x0, y0, x1, y1] = c.box, m = c.mask;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * W + x; if (!m[i]) continue;
      const edge = x === 0 || y === 0 || !m[i - 1] || !m[i + 1] || !m[i - W] || !m[i + W];
      const k = edge ? 1 : 0.38;
      for (let ch = 0; ch < 3; ch++) d[i * 4 + ch] = d[i * 4 + ch] * (1 - k) + col[ch] * k;
    }
  }
  p.layers.forEach((L, i) => {
    const col = PALETTE[i % PALETTE.length];
    for (const sh of L.shapes) for (let k = 0; k < sh.length; k++) {
      const a = sh[k], b = sh[(k + 1) % sh.length]; line(out, a[0], a[1], b[0], b[1], col, 1, 0.55);
    }
    const [px, py] = L.pivot; // 돌림축: 굵은 점과 십자
    line(out, px - 7, py, px + 7, py, col, 2); line(out, px, py - 7, px, py + 7, col, 2); disc(out, px, py, 3, [255, 255, 255]);
    const pts = L.shapes[0], cx = pts.reduce((s, q) => s + q[0], 0) / pts.length, cy = pts.reduce((s, q) => s + q[1], 0) / pts.length;
    const label = String(i + 1), w = label.length * 8 + 6;
    fillRect(out, Math.round(cx - w / 2), Math.round(cy - 8), w, 16, col); drawText(out, Math.round(cx - w / 2) + 4, Math.round(cy - 5), label, [255, 255, 255]);
  });
  return out;
}

/** 부위마다 잘린 픽셀 수. 0이면 모양이 그림 밖이나 투명한 곳에 있다는 뜻이에요. */
function cutCounts(p) {
  const B = build(p), n = p.layers.map(() => 0);
  for (const c of B.cuts) n[c.li] += c.count;
  return n;
}

function framesStrip(p, n) {
  const img = projectImage(p), k = Math.min(1, 220 / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k)), cells = [];
  for (let i = 0; i < n; i++) {
    const c = checker(renderSized(p, i / n, { w, h }));
    drawText(c, 4, 4, String(i + 1), [40, 60, 110]);
    cells.push(c);
  }
  const rows = [];
  for (let i = 0; i < cells.length; i += 4) rows.push(hstack(cells.slice(i, i + 4)));
  if (rows.length === 1) return rows[0];
  const W = Math.max(...rows.map((r) => r.width)), H = rows.reduce((s, r) => s + r.height, 0) + 8 * (rows.length - 1), out = blank(W, H);
  out.data.fill(255);
  let oy = 0;
  for (const r of rows) { for (let y = 0; y < r.height; y++) out.data.set(r.data.subarray(y * r.width * 4, (y + 1) * r.width * 4), (oy + y) * W * 4); oy += r.height + 8; }
  return out;
}

/** mode: 'parts'(부위 표시와 좌표 눈금) 또는 'motion'(한 바퀴를 n장으로 나눈 장면). */
export async function preview({ project, mode = 'parts', frames = 8, out } = {}) {
  const { path, project: p } = await open(project);
  if (!['parts', 'motion'].includes(mode)) throw new Error("mode는 'parts' 또는 'motion'이에요");
  const n = Math.max(2, Math.min(16, Math.round(+frames || 8)));
  let im = mode === 'parts' ? partsOverlay(p) : framesStrip(p, n);
  if (Math.max(im.width, im.height) > 1400) { const s = 1400 / Math.max(im.width, im.height); im = resize(im, Math.round(im.width * s), Math.round(im.height * s)); }
  const file = out ? outPath(out, '.png', path) : join(dirname(path), `${basename(path, '.json')}.preview-${mode}.png`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, encodePNG(im));
  const counts = cutCounts(p);
  const legend = p.layers.map((L, i) => `${i + 1}. ${L.name} (${L.motion}, 축 ${L.pivot.join(',')}, ${L.cut === 'polygon' ? '다각형 그대로' : '외곽선 맞춤'} ${counts[i]}픽셀${counts[i] ? '' : ' ⚠ 잘린 곳이 없어요'})`).join('\n');
  return {
    text: mode === 'parts'
      ? `부위 미리보기: ${file}\n색칠된 곳이 실제로 잘려 움직이는 픽셀이고, 가는 선은 준 다각형이에요. 눈금 숫자는 픽셀 좌표예요 (왼쪽 위가 0,0). 십자는 돌림축이에요.\n${legend || '아직 부위가 없어요'}`
      : `움직임 미리보기: ${file} (한 바퀴를 ${n}장으로, 왼쪽 위부터 차례로)`,
    data: { project: path, file, mode },
    images: [file],
  };
}

/* ---------- AI 작업 ---------- */

export async function start({ project, kind = 'frame', part, change, name, candidates = 2, mock = false } = {}) {
  const { path, project: p } = await open(project);
  const r = await startJob(path, p, { kind, part, change, name, candidates });
  if (mock) await mockCandidates(path, p, r.job.id);
  return {
    text: `${r.instructions}\n\n작업 번호: ${r.job.id}${mock ? '\n(연습용 가짜 후보를 이미 넣었어요. 바로 검사하세요.)' : ''}`,
    data: { project: path, job: r.job.id, kind: r.job.kind, dir: r.dir, files: r.files, size: [r.job.W, r.job.H], prompt: r.job.prompt },
    images: [r.files.hint],
  };
}

export async function review({ project, job } = {}) {
  const { path, project: p } = await open(project);
  const r = await reviewJob(path, p, job);
  const lines = r.results.map((x) => `후보 ${x.index}: ${{ pass: '통과', warn: '주의', fail: '걸러짐' }[x.verdict]} ${x.score}점${x.whiteBackgroundRemoved ? ' (흰 배경 지움)' : ''}${x.issues.length ? `\n  - ${x.issues.join('\n  - ')}` : ''}`);
  const tail = r.best
    ? `추천: 후보 ${r.best}. 비교 그림(왼쪽 원래, 가운데 합친 결과, 오른쪽 달라진 곳, 아래 확대)을 직접 보고 캐릭터가 같은지, 바꾸려던 모습이 맞는지 확인한 뒤 채택하세요.`
    : '쓸 만한 후보가 없어요. 요청을 더 구체적으로 해서 다시 그려 cand-N.png를 덮어쓴 뒤 다시 검사하세요.';
  return {
    text: `${lines.join('\n')}\n${tail}`,
    data: { project: path, job, best: r.best, results: r.results.map(({ mtime, ...x }) => x) },
    images: r.results.filter((x) => x.compare).map((x) => x.compare),
  };
}

export async function adopt({ project, job, candidate, acceptWarnings = false, force = false } = {}) {
  const { path, project: p } = await open(project);
  if (!Number.isInteger(+candidate) || +candidate < 1) throw new Error('candidate는 1부터 시작하는 후보 번호예요');
  const r = await adoptCandidate(path, p, job, +candidate, { acceptWarnings, force });
  await saveProject(path, p);
  return { text: `${r.message}\n움직임 미리보기(motion)로 결과를 확인해 보세요.`, data: { project: path, ...r } };
}

export async function jobInfo({ project, job } = {}) {
  const path = projectPath(project);
  const { job: j, dir } = await loadJob(path, job);
  const { prompt, ...rest } = j;
  return { text: (await readFile(join(dir, 'prompt.txt'), 'utf8')).trim(), data: { project: path, dir, ...rest, prompt } };
}

/* ---------- 레이어 검사와 고치기 ---------- */

const redrawName = (r) => (!r ? '잘라 낸 그대로' : `자동 다듬기(${{ line: '선 다시 긋기', open: '잘린 쪽 열기', keep: '실루엣만' }[r.seam]}, ${r.smooth})`);

function layerLines(p, c) {
  return p.layers.map((L, i) => {
    const x = c.layers[i], how = L.sprite && x ? (build(p).pieces.some((q) => q.li === i && q.sprite) ? 'AI가 다시 그린 레이어' : redrawName(L.redraw)) : redrawName(L.redraw);
    return `${i + 1}. ${L.name}: ${x.score}점 (튀어나온 선 끝 ${x.ends}, 작은 점 ${x.dots}, 외곽선 +${x.added}/-${x.lost}) · ${how}`;
  }).concat(`몸: ${c.body.score}점 (튀어나온 선 끝 ${c.body.ends}, 작은 점 ${c.body.dots}, 외곽선 +${c.body.added}/-${c.body.lost})`);
}

function advice(p, c) {
  const out = [], bad = c.layers.map((x, i) => ({ ...x, i })).filter((x) => x.score >= 3).sort((a, b) => b.score - a.score);
  for (const x of bad.slice(0, 3)) out.push(`- "${x.name}" 레이어를 AI로 통째로 다시 그려 보세요: start_job kind=layer part="${x.name}"`);
  if (c.body.score >= 6) out.push('- 몸 쪽 흠이 많아요. 떼어 낸 부위 뒤 몸을 AI로 다시 메워 보세요: start_job kind=fill');
  if (!out.length) out.push('- 큰 흠이 없어요. 움직임 미리보기로 한 번 더 눈으로 확인하세요.');
  return out;
}

async function writeSheet(path, p, c, tag) {
  const file = join(dirname(path), `${basename(path, '.json')}.${tag}.png`);
  await writeFile(file, encodePNG(checkSheet(p, c)));
  return file;
}

/**
 * 레이어 검사: 프레임마다 그려서 원래 그림보다 늘어난 선 끝·점을 찾고, 가만히 있는 장면의 외곽선을 원래 그림과 비교해 레이어별로 나눠요.
 */
export async function check({ project, frames = 12 } = {}) {
  const { path, project: p } = await open(project);
  const c = checkProject(p, { frames: Math.max(4, Math.min(24, Math.round(+frames || 12))) });
  const file = await writeSheet(path, p, c, 'check');
  return {
    text: [`검사 점수 ${c.score} (낮을수록 깨끗해요). 가만히 있는 장면의 외곽선: 원래 그림에 없던 선 ${c.rest.added}픽셀, 사라진 선 ${c.rest.lost}픽셀`,
      ...layerLines(p, c), '', '다음에 할 일', ...advice(p, c),
      `검사 그림: ${file} (빨간 점=튀어나온 선 끝, 파란 점=작은 점, 마지막 칸=원래 그림과 다른 외곽선)`].join('\n'),
    data: { project: path, score: c.score, rest: { added: c.rest.added, lost: c.rest.lost }, layers: c.layers, body: c.body, sheet: file },
    images: [file],
  };
}

/**
 * 고치기 반복: 검사 → 흠이 가장 많은 레이어부터 자동 다듬기 방법을 바꿔 가며 다시 그려 붙이고 다시 검사 → 나아진 것만 남겨요.
 */
export async function refine({ project, frames = 8, rounds = 2 } = {}) {
  const { path, project: p } = await open(project);
  const r = refineProject(p, { frames: Math.max(4, Math.min(16, Math.round(+frames || 8))), rounds: Math.max(1, Math.min(4, Math.round(+rounds || 2))) });
  await saveProject(path, p);
  const file = await writeSheet(path, p, r.after, 'check');
  return {
    text: [`검사 점수 ${r.before.score} → ${r.after.score} (낮을수록 깨끗해요)`,
      ...(r.steps.length ? r.steps.map((x) => `- ${x.layer}: ${redrawName(x.from)} → ${redrawName(x.to)}`) : ['- 바꿔서 나아지는 레이어가 없었어요']),
      ...layerLines(p, r.after), '', '다음에 할 일', ...advice(p, r.after), `검사 그림: ${file}`].join('\n'),
    data: { project: path, before: r.before.score, after: r.after.score, steps: r.steps, layers: r.after.layers, body: r.after.body, sheet: file },
    images: [file],
  };
}

/* ---------- 내보내기 ---------- */

export async function exportProject({ project, format = 'webp', out, fps = 24, size = 0, bg = 'none' } = {}) {
  const { path, project: p } = await open(project);
  if (!FORMATS.includes(format)) throw new Error(`format은 ${FORMATS.join(', ')} 중 하나예요`);
  const stem = join(dirname(path), basename(path, '.json'));
  const def = { webp: `${stem}.webp`, sheet: `${stem}.sheet.png`, svg: `${stem}.svg`, frames: `${stem}.frames` }[format];
  const dest = out ? outPath(out, { webp: '.webp', sheet: '.png', svg: '.svg', frames: '' }[format], path) : def;
  const r = await exportAnimation(p, format, dest, { fps, size, bg });
  return {
    text: `${format} 파일을 만들었어요 (${r.width}×${r.height}${r.frames ? `, ${r.frames}장, ${r.fps}fps` : ''}):\n${r.files.length > 4 ? `${r.files.slice(0, 2).join('\n')}\n… 모두 ${r.files.length}개` : r.files.join('\n')}`,
    data: { project: path, format, ...r },
  };
}
