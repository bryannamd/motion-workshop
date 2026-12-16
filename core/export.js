// 내보내기: 움직이는 WebP, 스프라이트 시트(PNG + JSON), SVG, PNG 장면들. 화면 없이 만들어요.
import { writeFile, mkdir, readFile, readdir, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, basename, join, resolve } from 'node:path';
import { encodePNG } from '../server/png.js';
import { muxAnimatedWebp } from '../web/js/webp.js';
import { sheetLayout, sheetMeta, outputSize, frameDurations } from '../web/js/sprites.js';
import { transformCss, visibilityCss, escAttr } from '../web/js/svg.js';
import { frameIndexAt, motionM } from '../web/js/motion.js';
import { encodeVP8L } from './vp8l.js';
import { build, renderSized, projectImage, pieceM, pngDataUrl } from './project.js';
import { alphaBBox, crop, blank, parseColor } from './raster.js';

export const FORMATS = ['webp', 'sheet', 'svg', 'frames'];
const FPS = [12, 15, 24, 30];

export function exportOptions(project, { fps = 24, size = 0, bg = 'none' } = {}) {
  fps = +fps; if (!FPS.includes(fps)) throw new Error(`fps는 ${FPS.join(', ')} 중 하나로 주세요`);
  size = +size || 0; if (size && (size < 16 || size > 2048)) throw new Error('size는 0(원래 크기) 또는 16~2048로 주세요');
  if (bg !== 'none' && !parseColor(bg)) throw new Error('bg는 none 또는 #rrggbb로 주세요');
  const img = projectImage(project), sz = outputSize(img.width, img.height, size);
  return { fps, bg, sz, n: Math.round(project.loop * fps) };
}

/** 옆에 쓸 JSON이 다른 종류의 파일(특히 작업 파일)이면 덮어쓰지 않아요. 같은 종류의 설명 파일만 바꿔요. */
async function guardJson(path, kind) {
  if (!existsSync(path)) return;
  let d = null; try { d = JSON.parse(await readFile(path, 'utf8')); } catch { /* JSON이 아니면 아래에서 막아요 */ }
  if (!d || d.app !== 'motion-workshop' || d.kind !== kind) throw new Error(`${basename(path)} 파일이 이미 있고 이 도구가 만든 ${kind} 설명 파일이 아니라서 덮어쓰지 않았어요. 다른 이름을 골라 주세요`);
}
async function put(path, data) { await mkdir(dirname(resolve(path)), { recursive: true }); await writeFile(path, data); }

/** 움직이는 WebP(무손실). */
export async function exportWebp(project, out, opts) {
  const { fps, bg, sz, n } = exportOptions(project, opts), frames = [];
  for (let i = 0; i < n; i++) frames.push([{ id: 'VP8L', data: encodeVP8L(renderSized(project, i / n, { bg, w: sz.w, h: sz.h })) }]);
  const bytes = muxAnimatedWebp(frames, { width: sz.w, height: sz.h, durationMs: frameDurations(n, project.loop * 1000), alpha: bg === 'none' });
  await put(out, bytes);
  return { files: [out], width: sz.w, height: sz.h, frames: n, fps, bytes: bytes.length };
}

/** 스프라이트 시트 PNG 한 장과 설명 JSON. out은 .png 경로예요. */
export async function exportSheet(project, out, opts) {
  const { fps, bg, sz, n } = exportOptions(project, opts), lay = sheetLayout(n, sz.w, sz.h), sheet = blank(lay.width, lay.height);
  lay.cells.forEach((cell, i) => {
    const f = renderSized(project, i / n, { bg, w: sz.w, h: sz.h });
    for (let y = 0; y < f.height; y++) sheet.data.set(f.data.subarray(y * f.width * 4, (y + 1) * f.width * 4), ((cell.y + y) * lay.width + cell.x) * 4);
  });
  const png = out.endsWith('.png') ? out : `${out}.png`, json = png.replace(/\.png$/, '.json');
  const meta = sheetMeta({ name: project.name, image: basename(png), layout: lay, fps, loopSec: project.loop });
  await guardJson(json, 'spritesheet');
  await put(png, encodePNG(sheet)); await put(json, JSON.stringify(meta, null, 2));
  return { files: [png, json], width: lay.width, height: lay.height, frames: n, fps };
}

/** PNG 장면 여러 장을 폴더에. 장마다 길이는 frames.json에 적어요. */
export async function exportFrames(project, outDir, opts) {
  const { fps, bg, sz, n } = exportOptions(project, opts), durs = frameDurations(n, project.loop * 1000), files = [];
  const meta = join(outDir, 'frames.json');
  await guardJson(meta, 'frames');
  for (let i = 0; i < n; i++) {
    const f = join(outDir, `frame-${String(i).padStart(3, '0')}.png`);
    await put(f, encodePNG(renderSized(project, i / n, { bg, w: sz.w, h: sz.h }))); files.push(f);
  }
  // 전에 더 많은 장으로 내보냈다면 남은 장면 파일(frame-NNN.png)만 지워요. 다른 파일은 건드리지 않아요.
  for (const f of await readdir(outDir)) {
    const m = /^frame-(\d{3,})\.png$/.exec(f);
    if (m && +m[1] >= n) await unlink(join(outDir, f));
  }
  await put(meta, JSON.stringify({ app: 'motion-workshop', kind: 'frames', name: project.name, fps, loopSeconds: project.loop, size: { w: sz.w, h: sz.h }, frames: files.map((f, i) => ({ file: basename(f), duration: durs[i] })) }, null, 2));
  return { files: [...files, meta], width: sz.w, height: sz.h, frames: n, fps };
}

/** CSS로 움직이는 SVG (화면의 SVG 내보내기와 같은 방식). */
export async function exportSvg(project, out, { bg = 'none' } = {}) {
  if (bg !== 'none' && !parseColor(bg)) throw new Error('bg는 none 또는 #rrggbb로 주세요');
  const B = build(project), { W, H } = B, loop = project.loop, N = Math.max(24, Math.round(loop * 30)), us = [...Array(N + 1)].map((_, i) => i / N);
  const css = [], els = { back: [], front: [] }; let k = 0;
  project.layers.forEach((L, li) => {
    const z = L.z === 'back' ? 'back' : 'front', vis = us.map((u) => frameIndexAt(L, u));
    B.pieces.filter((p) => p.li === li).forEach((p) => {
      const id = `p${k++}`;
      css.push(transformCss(id, us.map((u) => pieceM(L, u, [p.cx, p.cy], p.si)), loop));
      const g = `<g id="${id}" class="m"><image x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" href="${pngDataUrl(p.img)}"/></g>`;
      if (vis.some((v) => v > 0)) { css.push(visibilityCss(`${id}v`, vis.map((v) => v === 0), loop)); els[z].push(`<g id="${id}v">${g}</g>`); } else els[z].push(g);
    });
    (B.frames[li] || []).forEach((fr, j) => {
      if (!fr) return;
      const id = `f${k++}`;
      css.push(transformCss(id, us.map((u) => pieceM(L, u, [fr.cx, fr.cy], 0)), loop));
      css.push(visibilityCss(`${id}v`, vis.map((v) => v === j + 1), loop));
      els[z].push(`<g id="${id}v"><g id="${id}" class="m"><image x="${fr.x}" y="${fr.y}" width="${fr.width}" height="${fr.height}" href="${pngDataUrl(fr.img)}"/></g></g>`);
    });
  });
  const w = project.whole;
  css.push(transformCss('w', us.map((u) => motionM(w.motion, u, w.amt, w.speed || 1, 0, B.wholePivot, 0)), loop));
  const bb = alphaBBox(B.base) || [0, 0, W, H], bc = crop(B.base, bb[0], bb[1], bb[2] - bb[0], bb[3] - bb[1]);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
<style>.m,#w{transform-box:view-box;transform-origin:0 0}${css.join('')}@media(prefers-reduced-motion:reduce){*{animation:none!important}}</style>
${bg !== 'none' ? `<rect width="${W}" height="${H}" fill="${escAttr(bg)}"/>` : ''}<g id="w">${els.back.join('')}<image x="${bb[0]}" y="${bb[1]}" width="${bc.width}" height="${bc.height}" href="${pngDataUrl(bc)}"/>${els.front.join('')}</g>
</svg>`;
  await put(out, svg);
  return { files: [out], width: W, height: H, bytes: Buffer.byteLength(svg) };
}

export async function exportAnimation(project, format, out, opts = {}) {
  if (format === 'webp') return exportWebp(project, out, opts);
  if (format === 'sheet') return exportSheet(project, out, opts);
  if (format === 'frames') return exportFrames(project, out, opts);
  if (format === 'svg') return exportSvg(project, out, opts);
  throw new Error(`format은 ${FORMATS.join(', ')} 중 하나로 주세요`);
}
