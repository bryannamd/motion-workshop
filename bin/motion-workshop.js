#!/usr/bin/env node
// 움직임 공방 명령줄 도구. 사람도, 클로드 코드나 코덱스 같은 AI도 터미널에서 바로 쓸 수 있어요.
// 그림 생성 API 키는 필요 없어요. 그림은 부르는 쪽(AI)이 그리고, 이 도구는 준비·검사·합성·내보내기를 해요.
import * as api from '../core/api.js';

const HELP = `움직임 공방 (motion-workshop) 명령줄 도구

쓰는 법: motion-workshop <명령> [인자] [옵션]

  new <작업.json> --image 캐릭터.png      새 작업 만들기 (--sample tori 로 샘플)
        [--name 이름] [--keep-white] [--overwrite]
  status <작업.json>                      부위, 프레임, AI 작업 상태 보기
  parts <작업.json> --set '<JSON 목록>'   부위 정하기 (--set-file 파일.json 도 돼요)
        [--replace] [--remove 이름,이름] [--whole breathe] [--loop 2]
  preview <작업.json> [--mode parts|motion] [--frames 8] [--out 파일.png]
  job start <작업.json> --part 눈 --change blink   AI 프레임 작업 만들기
        (--kind fill 이면 떼어 낸 부위 뒤 몸 채우기, --kind layer --part 팔 이면 그 부위만 따로 통째로 다시 그리기)
        [--candidates 2] [--name 이름] [--mock]
  job show <작업.json> <작업번호>          그릴 내용 다시 보기
  job review <작업.json> <작업번호>        후보(cand-N.png) 검사와 비교 그림 만들기
  job adopt <작업.json> <작업번호> <후보번호> [--accept-warnings] [--force]
  check <작업.json> [--frames 12]          레이어 검사: 프레임마다 그려 원래 그림과 비교, 레이어별 점수와 검사 그림
  refine <작업.json> [--frames 8] [--rounds 2]  고치기 반복: 흠 많은 레이어부터 다시 그려 붙여 보고 나아진 것만 남기기
  layer get <작업.json> --part 팔          다시 그릴 레이어 재료 받기 (--part 몸 이면 몸 레이어)
  layer submit <작업.json> --part 팔 --image 그린.png [--x 0 --y 0] [--adopt] [--accept-warnings] [--job 작업번호]
                                          그린 레이어 검사·움직임 비교·점수 비교 (--adopt 이면 나아질 때만 넣기)
  frame rm <작업.json> --part 눈 [--frame 이름|번호|all]
  export <작업.json> [--format webp|sheet|svg|frames] [--out 경로] [--fps 24] [--size 0] [--bg none]
  mcp                                     MCP 서버로 실행 (AI 도구에 연결할 때)

공통 옵션: --json (결과를 JSON으로)

부위 모양: 점 목록 [[x,y],...], 사각형 {"x":..,"y":..,"w":..,"h":..}, 타원 {"cx":..,"cy":..,"rx":..,"ry":..,"angle":0}
부위 예: [{"name":"팔","shape":{"x":80,"y":220,"w":70,"h":120},"motion":"wave","pivot":[150,330]}]
자르기: 기본은 "cut":"snap"(외곽선 맞춤). 모양 안에서 그 부위의 색 면과 외곽선만 골라 자르고 몸은 넣지 않아요.
        외곽선이 몸 쪽으로 열려 일부만 잡히면 "cut":"polygon"(다각형 그대로)으로 바꾸세요.
움직임: ${api.MOTION_HELP}
`;

const BOOL = new Set(['json', 'replace', 'keep-white', 'overwrite', 'mock', 'accept-warnings', 'force', 'help', 'adopt']);

export function parseArgs(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { opt.help = true; continue; }
    if (!a.startsWith('--')) { pos.push(a); continue; }
    let k = a.slice(2), v;
    const eq = k.indexOf('=');
    if (eq >= 0) { v = k.slice(eq + 1); k = k.slice(0, eq); } else if (BOOL.has(k)) v = true;
    else { if (i + 1 >= argv.length) throw new Error(`--${k} 뒤에 값이 필요해요`); v = argv[++i]; }
    opt[k] = v;
  }
  return { pos, opt };
}

const need = (v, what) => { if (v === undefined || v === '') throw new Error(`${what}을(를) 알려 주세요. motion-workshop --help 를 보세요`); return v; };
const json = (s, what) => { try { return JSON.parse(s); } catch { throw new Error(`${what}이(가) 올바른 JSON이 아니에요`); } };

export async function run(argv) {
  const { pos, opt } = parseArgs(argv);
  const [cmd, sub] = pos;
  if (!cmd || opt.help || cmd === 'help') return { text: HELP };
  if (cmd === 'new') return api.create({ project: need(pos[1], '작업 파일'), image: opt.image, sample: opt.sample, name: opt.name, removeWhite: !opt['keep-white'], overwrite: !!opt.overwrite });
  if (cmd === 'status') return api.status({ project: need(pos[1], '작업 파일') });
  if (cmd === 'parts') {
    let list = [];
    if (opt.set) list = json(opt.set, '--set');
    else if (opt['set-file']) { const { readFile } = await import('node:fs/promises'); list = json(await readFile(api.resolvePath(opt['set-file']), 'utf8'), '--set-file'); }
    if (list && !Array.isArray(list)) list = [list];
    return api.parts({ project: need(pos[1], '작업 파일'), parts: list, replace: !!opt.replace, remove: opt.remove ? String(opt.remove).split(',').map((s) => s.trim()).filter(Boolean) : [], whole: opt.whole ? { motion: opt.whole } : undefined, loop: opt.loop });
  }
  if (cmd === 'preview') return api.preview({ project: need(pos[1], '작업 파일'), mode: opt.mode, frames: opt.frames, out: opt.out });
  if (cmd === 'check') return api.check({ project: need(pos[1], '작업 파일'), frames: opt.frames });
  if (cmd === 'refine') return api.refine({ project: need(pos[1], '작업 파일'), frames: opt.frames, rounds: opt.rounds });
  if (cmd === 'export') return api.exportProject({ project: need(pos[1], '작업 파일'), format: opt.format, out: opt.out, fps: opt.fps ?? 24, size: opt.size ?? 0, bg: opt.bg ?? 'none' });
  if (cmd === 'layer' && sub === 'get') return api.getLayer({ project: need(pos[2], '작업 파일'), part: need(opt.part, '--part') });
  if (cmd === 'layer' && sub === 'submit') return api.submitLayer({ project: need(pos[2], '작업 파일'), part: opt.part, job: opt.job, image: need(opt.image, '--image'), x: opt.x, y: opt.y, adopt: !!opt.adopt, acceptWarnings: !!opt['accept-warnings'] });
  if (cmd === 'frame' && sub === 'rm') return api.removeFrame({ project: need(pos[2], '작업 파일'), part: need(opt.part, '--part'), frame: opt.frame ?? 'all' });
  if (cmd === 'job') {
    const project = need(pos[2], '작업 파일');
    if (sub === 'start') return api.start({ project, kind: opt.kind, part: opt.part, change: opt.change, name: opt.name, candidates: opt.candidates, mock: !!opt.mock });
    if (sub === 'show') return api.jobInfo({ project, job: need(pos[3], '작업 번호') });
    if (sub === 'review') return api.review({ project, job: need(pos[3], '작업 번호') });
    if (sub === 'adopt') return api.adopt({ project, job: need(pos[3], '작업 번호'), candidate: need(pos[4], '후보 번호'), acceptWarnings: !!opt['accept-warnings'], force: !!opt.force });
  }
  throw new Error(`모르는 명령이에요: ${pos.join(' ')}. motion-workshop --help 를 보세요`);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'mcp') { await import('../mcp/server.js'); return; }
  const asJson = argv.includes('--json');
  try {
    const r = await run(argv);
    if (asJson) process.stdout.write(`${JSON.stringify({ ok: true, text: r.text, data: r.data ?? null, images: r.images ?? [] }, null, 2)}\n`);
    else process.stdout.write(`${r.text}\n`);
  } catch (e) {
    if (asJson) process.stdout.write(`${JSON.stringify({ ok: false, error: e.message })}\n`);
    else process.stderr.write(`오류: ${e.message}\n`);
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL((await import('node:fs')).realpathSync(process.argv[1])).href;
if (isMain) main();
