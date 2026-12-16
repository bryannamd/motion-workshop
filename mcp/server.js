#!/usr/bin/env node
// 움직임 공방 MCP 서버 (stdio). 클로드 코드, 코덱스, 안티그래비티(agy) 같은 AI 도구가 직접 불러 써요.
// MCP 전용이에요. 그림 생성 API 키를 쓰지 않아요: 그림은 이 서버를 부르는 AI가 직접 그리고 검토하고,
// 이 서버는 재료 준비·검사·비교·합성·내보내기를 맡아요.
// 기댈 꾸러미 없이 MCP의 JSON-RPC(한 줄에 메시지 하나)를 직접 다룹니다. 표준 출력에는 MCP 메시지만 써요.
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import * as api from '../core/api.js';

const SERVER = { name: 'motion-workshop', version: '1.1.0' };
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_IMAGES = 4;
const allowMock = process.env.MW_ALLOW_MOCK === '1';

export const INSTRUCTIONS = `움직임 공방: 캐릭터 그림 한 장(PNG)을 부위별로 움직이는 애니메이션(WebP, 스프라이트 시트, SVG)으로 만들어요.
이 서버는 그림을 그리지 않고, 그림 생성 API 키도 쓰지 않아요. 그리는 일과 보는 일은 당신(부르는 AI)이 해요: 서버가 레이어의 그림·마스크·맥락을 넘겨주면 당신이 그 레이어를 다시 그려 돌려주고, 서버는 원래 그림과 겹쳐 보고 붙여서 움직여 본 뒤 점수와 비교 그림을 돌려줘요. 비교 그림을 직접 보고 판단해요. 그림 생성 기능이 없으면 코드(예: Python Pillow)로 원래 그림을 고쳐 그려도 돼요.

순서
1. new_project: 캐릭터 PNG로 작업 파일(.json)을 만들어요. sample:"tori"로 연습할 수 있어요.
2. preview(mode:"parts"): 좌표 눈금이 그려진 그림을 보고, 움직일 부위(팔, 꼬리, 눈 등)의 좌표를 읽어요.
3. set_parts: 부위 모양(사각형·타원·점 목록), 움직임, 돌림축(pivot: 팔이면 어깨, 꼬리면 뿌리)을 정해요. 모양은 부위를 넉넉히 감싸되 몸 안쪽으로 깊이 들어가지 않게 그리면, 외곽선 맞춤이 부위의 색 면과 외곽선만 골라 잘라요. 다시 preview(parts)로 색칠된 곳(실제로 잘리는 픽셀)이 부위만 덮는지 확인하고 고쳐요.
4. preview(mode:"motion"): 움직임을 확인해요. 여기까지만으로도 내보낼 수 있어요.
5. (선택) 새 모습이 필요하면 start_job → 안내대로 cand-1.png 등을 그려 저장 → review_job → 비교 그림을 직접 보고 → adopt_candidate.
   - kind:"frame": 한 부위의 새 모습(change: blink, mouth, armUp 또는 자유 글)
   - kind:"fill": 떼어 낸 부위 뒤에 가려져 있던 몸 채우기 (팔이 크게 움직일 때 생기는 빈틈을 메워요)
   - kind:"layer": 한 부위만 따로 깨끗한 레이어로 통째로 다시 그리기 (잘린 조각에 묻은 이웃 선 토막과 거친 가장자리를 없애요)
   - 검사에서 '걸러짐'인 후보는 쓰지 말고 다시 그려요. '주의'는 비교 그림을 보고 괜찮을 때만 accept_warnings로 채택해요.
6. 레이어 검사와 고치기 (자잘한 흠을 없애는 반복):
   - check_layers: 프레임마다 그려 원래 그림보다 늘어난 선 끝·점을 찾고, 가만히 있는 장면의 외곽선을 원래 그림과 비교해 레이어(부위)별 점수를 매겨요. 검사 그림을 꼭 보세요.
   - refine_layers: 흠이 많은 레이어부터 자동 다듬기 방법을 바꿔 다시 그리고 붙여 다시 검사해, 나아진 것만 남겨요.
   - 그래도 흠이 남은 레이어는 직접 다시 그려요:
     a. get_layer(part: 부위 이름, 몸이면 "몸"): 그 레이어 그림, 실제로 보이는 곳(seen), 돌림축, 선 굵기·색, 할 일 안내를 받아요.
     b. 안내대로 그 레이어만 원래 그림과 같은 크기의 투명 PNG로 그려요(몸 앞 부위는 관절 끝을 둥글게 닫고, 몸 뒤 부위는 가려진 곳까지 이어 그려요. 몸은 떼어 낸 부위 밑을 이어 그리고 몸 뒤 부위 자리는 비워요).
     c. submit_layer(part, image: 그린 PNG): 서버가 원래 그림과 겹쳐 보고, 붙여서 움직여 보고, 지금과 점수를 비교해 비교 그림과 함께 돌려줘요. 그림을 직접 보고 고쳐 그려 다시 넘기기를 되풀이해요.
     d. 나아졌고 비교 그림이 괜찮으면 submit_layer에 adopt:true(주의가 있으면 accept_warnings:true도)를 주거나 adopt_candidate로 넣어요. 점수가 나아지지 않으면 넣지 않아요.
   - 다시 check_layers로 확인하고, 깨끗해질 때까지 되풀이해요.
7. export_animation: webp(앱용 움직이는 그림), sheet(스프라이트 시트 PNG+JSON), svg, frames(PNG 여러 장).

경로는 절대 경로가 가장 확실해요. 상대 경로는 서버의 작업 폴더(MW_WORKDIR, 없으면 서버를 띄운 폴더) 기준이에요.
같은 작업 파일은 웹 화면(npm start)에서도 열고 고칠 수 있어요.`;

const P = { type: 'string', description: '작업 파일(.json) 경로' };
const SHAPE = {
  description: '모양 하나: 점 목록 [[x,y],...] 또는 사각형 {x,y,w,h} 또는 타원 {cx,cy,rx,ry,angle}. 좌표는 원래 그림 픽셀(왼쪽 위 0,0).',
  oneOf: [
    { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, minItems: 3 },
    { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } }, required: ['x', 'y', 'w', 'h'] },
    { type: 'object', properties: { cx: { type: 'number' }, cy: { type: 'number' }, rx: { type: 'number' }, ry: { type: 'number' }, angle: { type: 'number' } }, required: ['cx', 'cy', 'rx', 'ry'] },
  ],
};

export const TOOLS = [
  {
    name: 'new_project',
    description: '캐릭터 PNG 한 장(투명 배경 권장, 흰 배경이면 자동으로 지움)으로 새 작업 파일을 만들어요. 긴 쪽이 1024보다 크면 줄여요.',
    inputSchema: { type: 'object', properties: {
      project: { ...P, description: '새로 만들 작업 파일(.json) 경로' },
      image: { type: 'string', description: '캐릭터 PNG 경로 (sample을 쓰면 생략)' },
      sample: { type: 'string', enum: api.SAMPLES, description: '연습용 샘플 캐릭터. 부위가 이미 정해져 있어요' },
      name: { type: 'string', description: '캐릭터 이름' },
      keep_white: { type: 'boolean', description: 'true면 흰 배경을 지우지 않아요' },
      overwrite: { type: 'boolean', description: 'true면 같은 이름의 파일을 덮어써요' },
    }, required: ['project'] },
    run: (a) => api.create({ project: a.project, image: a.image, sample: a.sample, name: a.name, removeWhite: !a.keep_white, overwrite: !!a.overwrite }),
  },
  {
    name: 'status',
    description: '작업 파일의 부위, 움직임, AI 프레임, 진행 중인 AI 작업을 보여 줘요.',
    inputSchema: { type: 'object', properties: { project: P }, required: ['project'] },
    run: (a) => api.status(a),
  },
  {
    name: 'set_parts',
    description: `움직일 부위를 정하거나 고쳐요. 같은 이름이면 고치고, 새 이름이면 더해요(replace:true면 목록 전체를 바꿔요). 모양을 생략하면 움직임만 바꿔요. 모양이 바뀐 부위의 AI 프레임은 위치가 맞지 않아 지워져요. 부위는 12개까지. 움직임 종류: ${api.MOTION_HELP}. blink(깜빡)와 twinkle(반짝)은 모양마다 제자리에서 움직이고, 나머지는 pivot을 축으로 움직여요.`,
    inputSchema: { type: 'object', properties: {
      project: P,
      parts: { type: 'array', description: '부위 목록', items: { type: 'object', properties: {
        name: { type: 'string', description: '부위 이름 (예: 팔, 꼬리, 눈)' },
        shape: SHAPE,
        shapes: { type: 'array', items: SHAPE, description: '모양 여러 개 (예: 두 눈). shape 대신 써요' },
        motion: { type: 'string', enum: api.MOTION_LIST },
        amt: { type: 'number', minimum: 0, maximum: 2, description: '세기 (기본 1)' },
        speed: { type: 'integer', enum: [1, 2, 3, 4], description: '한 바퀴에 몇 번 움직일지' },
        phase: { type: 'number', minimum: 0, maximum: 1, description: '시작을 늦추기 (0~1)' },
        pivot: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '돌림축 [x,y]. 팔은 어깨, 꼬리는 뿌리' },
        z: { type: 'string', enum: ['front', 'back'], description: '몸 앞(front) 또는 뒤(back)' },
        cut: { type: 'string', enum: ['snap', 'polygon'], description: "자르기: snap(기본, 외곽선 맞춤: 대충 그린 모양 안에서 그 부위의 색 면과 외곽선만 골라 자르고, 몸은 넣지 않아요) 또는 polygon(다각형 그대로: 외곽선이 몸 쪽으로 크게 열려 있어 snap이 일부만 잡을 때)" },
        frameMode: { type: 'string', enum: ['flash', 'cycle'], description: 'AI 프레임 쓰는 법: flash(잠깐 바뀜, 눈 깜빡이기) 또는 cycle(차례로 돌기)' },
        frameSpeed: { type: 'integer', enum: [1, 2, 3, 4] },
      }, required: ['name'] } },
      replace: { type: 'boolean' },
      remove: { type: 'array', items: { type: 'string' }, description: '지울 부위 이름들' },
      whole_motion: { type: 'string', enum: api.WHOLE_LIST, description: '몸 전체의 움직임' },
      whole_amount: { type: 'number', minimum: 0, maximum: 2 },
      loop: { type: 'number', minimum: 1, maximum: 4, description: '한 바퀴 길이(초)' },
    }, required: ['project'] },
    run: (a) => api.parts({ project: a.project, parts: a.parts || [], replace: !!a.replace, remove: a.remove || [], loop: a.loop,
      whole: a.whole_motion !== undefined || a.whole_amount !== undefined ? { ...(a.whole_motion !== undefined ? { motion: a.whole_motion } : {}), ...(a.whole_amount !== undefined ? { amt: a.whole_amount } : {}) } : undefined }),
  },
  {
    name: 'preview',
    description: 'PNG 미리보기를 만들어 그림으로 돌려줘요. mode "parts": 원래 그림 위에 좌표 눈금, 부위 테두리와 번호, 돌림축(십자)을 그려요. 부위 좌표를 정하거나 확인할 때 꼭 보세요. mode "motion": 한 바퀴를 여러 장으로 나눠 보여 줘요.',
    inputSchema: { type: 'object', properties: { project: P, mode: { type: 'string', enum: ['parts', 'motion'] }, frames: { type: 'integer', minimum: 2, maximum: 16, description: 'motion에서 나눌 장 수 (기본 8)' }, out: { type: 'string', description: '저장할 PNG 경로 (생략하면 작업 파일 옆)' } }, required: ['project'] },
    run: (a) => api.preview(a),
  },
  {
    name: 'start_job',
    description: 'AI 그림 작업을 만들어요. 작업 폴더에 원래 그림(input.png), 바꿀 곳을 분홍색으로 칠한 안내 그림(hint.png), 흑백 마스크(mask.png), 할 일(prompt.txt)을 써요. 돌려주는 안내대로 당신이 그림을 그려 cand-1.png, cand-2.png …로 저장한 다음 review_job을 부르세요.',
    inputSchema: { type: 'object', properties: {
      project: P,
      kind: { type: 'string', enum: ['frame', 'fill', 'layer'], description: 'frame: 한 부위의 새 모습 / fill: 떼어 낸 부위 뒤 몸 채우기 / layer: 한 부위만 따로 통째로 다시 그리기' },
      part: { type: 'string', description: 'frame, layer일 때 부위 이름 (미리보기의 1부터 세는 번호도 돼요)' },
      change: { type: 'string', description: "frame일 때 바꿀 모습: 'blink'(눈 감음), 'mouth'(입 벌림), 'armUp'(팔 들기) 또는 자유 글 (예: '혀를 내민 모습')" },
      name: { type: 'string', description: '프레임 이름 (생략하면 자동)' },
      candidates: { type: 'integer', minimum: 1, maximum: 4, description: '그릴 후보 수 (기본 2). 여러 장 그려 두면 고를 수 있어요' },
      ...(allowMock ? { mock: { type: 'boolean', description: '시험용: 가짜 후보를 자동으로 넣어요' } } : {}),
    }, required: ['project'] },
    run: (a) => api.start({ project: a.project, kind: a.kind, part: a.part, change: a.change, name: a.name, candidates: a.candidates, mock: allowMock && !!a.mock }),
  },
  {
    name: 'job_info',
    description: 'AI 작업의 할 일 안내와 파일 경로를 다시 보여 줘요.',
    inputSchema: { type: 'object', properties: { project: P, job: { type: 'string', description: '작업 번호' } }, required: ['project', 'job'] },
    run: (a) => api.jobInfo(a),
  },
  {
    name: 'review_job',
    description: '작업 폴더의 후보(cand-N.png)를 원래 그림과 비교해 자동 검사해요: 고르지 않은 곳이 바뀌었는지, 캐릭터 밖에 덩어리가 생겼는지, 원래에 없던 색이 많은지, 경계가 어긋나는지, 바뀐 곳이 비었는지. 판정(통과/주의/걸러짐), 점수, 비교 그림(원래 | 합친 결과 | 달라진 곳, 아래 확대)을 돌려줘요. 비교 그림을 직접 보고 같은 캐릭터인지 확인하세요.',
    inputSchema: { type: 'object', properties: { project: P, job: { type: 'string' } }, required: ['project', 'job'] },
    run: (a) => api.review(a),
  },
  {
    name: 'adopt_candidate',
    description: '검사한 후보를 작업에 넣어요. frame이면 고른 부위의 새 프레임으로, fill이면 몸 채우기 그림으로, layer면 그 부위의 새 레이어 그림으로. 고른 곳 밖은 원래 그림 그대로예요. 걸러진 후보는 force, 주의 후보는 accept_warnings가 있어야 해요.',
    inputSchema: { type: 'object', properties: { project: P, job: { type: 'string' }, candidate: { type: 'integer', minimum: 1 }, accept_warnings: { type: 'boolean' }, force: { type: 'boolean', description: '걸러진 후보도 억지로 넣어요. 사람이 비교 그림을 보고 괜찮다고 했을 때만 쓰세요' } }, required: ['project', 'job', 'candidate'] },
    run: (a) => api.adopt({ project: a.project, job: a.job, candidate: a.candidate, acceptWarnings: !!a.accept_warnings, force: !!a.force }),
  },
  {
    name: 'remove_frame',
    description: '부위의 AI 프레임을 지워요 (frame: 이름, 1부터 세는 번호, 또는 all).',
    inputSchema: { type: 'object', properties: { project: P, part: { type: 'string' }, frame: { type: 'string' } }, required: ['project', 'part'] },
    run: (a) => api.removeFrame(a),
  },
  {
    name: 'check_layers',
    description: '레이어 검사. 움직임을 여러 장으로 나눠 그려서 원래 그림보다 늘어난 선 끝(빨강)과 작은 점(파랑)을 찾고, 가만히 있는 장면의 외곽선을 원래 그림과 비교해요. 흠을 레이어(부위)별로 나눠 점수를 매기고, 다시 그릴 레이어를 알려 줘요. 검사 그림을 함께 돌려줘요.',
    inputSchema: { type: 'object', properties: { project: P, frames: { type: 'integer', minimum: 4, maximum: 24, description: '나눠 그릴 장 수 (기본 12)' } }, required: ['project'] },
    run: (a) => api.check(a),
  },
  {
    name: 'refine_layers',
    description: '고치기 반복. 흠이 많은 레이어부터 자동 다듬기 방법(잘라 낸 그대로, 실루엣만 다듬기, 선 다시 긋기 등)을 바꿔 다시 그리고 붙여서 다시 검사하고, 점수가 나아진 것만 작업 파일에 남겨요. 그림 생성 없이 돌아가요.',
    inputSchema: { type: 'object', properties: { project: P, frames: { type: 'integer', minimum: 4, maximum: 16 }, rounds: { type: 'integer', minimum: 1, maximum: 4 } }, required: ['project'] },
    run: (a) => api.refine(a),
  },
  {
    name: 'get_layer',
    description: '레이어 재료 꺼내기. 부위 하나(또는 "몸")를 부르는 AI가 직접 다시 그릴 수 있게 재료를 작업 폴더에 써요: 지금 레이어 그림(흰 바탕), 움직일 때 실제로 보이는 곳과 돌림축을 표시한 확대 그림, 선 굵기·색, 할 일 안내, 지금 점수. 그린 그림은 submit_layer로 넘겨요.',
    inputSchema: { type: 'object', properties: { project: P, part: { type: 'string', description: '부위 이름 또는 1부터 세는 번호. 몸(떼어 낸 부위를 뺀 몸 그림)은 "몸"' } }, required: ['project', 'part'] },
    run: (a) => api.getLayer(a),
  },
  {
    name: 'submit_layer',
    description: '부르는 AI가 그린 레이어를 받아 바로 검사해요. 원래 그림과 겹쳐 보고, 붙여서 움직여 본 뒤, 지금과 전체·레이어 점수를 비교해 비교 그림과 함께 돌려줘요(낮을수록 깨끗해요). adopt:true이면 검사를 통과하고 점수가 나아질 때만 작업 파일에 넣어요.',
    inputSchema: { type: 'object', properties: {
      project: P, part: { type: 'string', description: 'get_layer에 준 부위 이름 (몸이면 "몸")' }, job: { type: 'string', description: '작업 번호 (생략하면 그 부위의 열린 작업을 써요)' },
      image: { type: 'string', description: '그린 PNG 경로. 원래 그림과 같은 크기이거나, 작게 그렸으면 x·y로 놓을 자리를 줘요' },
      x: { type: 'integer' }, y: { type: 'integer' },
      adopt: { type: 'boolean', description: '통과하고 점수가 나아지면 바로 넣기' }, accept_warnings: { type: 'boolean' },
    }, required: ['project', 'image'] },
    run: (a) => api.submitLayer({ ...a, acceptWarnings: !!a.accept_warnings }),
  },
  {
    name: 'export_animation',
    description: '움직이는 그림을 파일로 내보내요. webp(움직이는 WebP, 무손실, 투명 배경 가능), sheet(스프라이트 시트 PNG + 프레임 정보 JSON, 게임 엔진·앱용), svg(CSS로 움직이는 SVG), frames(PNG 여러 장 + frames.json).',
    inputSchema: { type: 'object', properties: {
      project: P, format: { type: 'string', enum: ['webp', 'sheet', 'svg', 'frames'] },
      out: { type: 'string', description: '저장 경로 (frames는 폴더). 생략하면 작업 파일 옆' },
      fps: { type: 'integer', enum: [12, 15, 24, 30], description: 'svg는 CSS로 매끄럽게 움직여서 쓰지 않아요' }, size: { type: 'integer', description: '긴 쪽 픽셀 (0이면 원래 크기, 16~2048). svg는 늘려도 깨지지 않아서 쓰지 않아요' },
      bg: { type: 'string', description: "배경: 'none'(투명) 또는 '#rrggbb'" },
    }, required: ['project'] },
    run: (a) => api.exportProject({ project: a.project, format: a.format, out: a.out, fps: a.fps ?? 24, size: a.size ?? 0, bg: a.bg ?? 'none' }),
  },
];
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** 도구 결과를 MCP 응답 모양으로 바꿔요. 그림은 PNG로 함께 보내요. */
async function toContent(r, protocol) {
  const content = [{ type: 'text', text: r.text }];
  for (const f of (r.images || []).slice(0, MAX_IMAGES)) {
    try { content.push({ type: 'image', data: (await readFile(f)).toString('base64'), mimeType: 'image/png' }); } catch { /* 그림을 못 읽으면 글만 보내요 */ }
  }
  const out = { content };
  if (r.data && protocol >= '2025-06-18') out.structuredContent = r.data;
  return out;
}

export function createServer(send) {
  let protocol = VERSIONS[VERSIONS.length - 1], queue = Promise.resolve();
  const fail = (id, code, message, out = send) => out({ jsonrpc: '2.0', id, error: { code, message } });

  async function handle(msg, out) {
    const reply = (id, result) => out({ jsonrpc: '2.0', id, result });
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && msg.id !== undefined && msg.method === undefined) return; // 응답은 무시
      return fail(msg && msg.id !== undefined ? msg.id : null, -32600, 'Invalid Request', out);
    }
    const { id, method } = msg, params = msg.params && typeof msg.params === 'object' ? msg.params : {}, isNote = id === undefined;
    if (method === 'initialize') {
      const want = params.protocolVersion;
      protocol = VERSIONS.includes(want) ? want : VERSIONS[0];
      return reply(id, { protocolVersion: protocol, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS });
    }
    if (isNote) return; // notifications/initialized, cancelled 등
    if (method === 'ping') return reply(id, {});
    if (method === 'tools/list') return reply(id, { tools: TOOLS.map(({ run, ...t }) => t) });
    if (method === 'tools/call') {
      const tool = BY_NAME.get(params.name);
      if (!tool) return fail(id, -32602, `Unknown tool: ${params.name}`, out);
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      // 같은 작업 파일을 동시에 고치지 않게 한 번에 하나씩 처리해요.
      const job = queue.then(async () => {
        try { reply(id, await toContent(await tool.run(args), protocol)); } catch (e) { reply(id, { content: [{ type: 'text', text: `오류: ${e.message}` }], isError: true }); }
      });
      queue = job.catch(() => {});
      return job;
    }
    return fail(id, -32601, `Method not found: ${method}`, out);
  }

  return {
    async receive(line) {
      if (!line.trim()) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return fail(null, -32700, 'Parse error'); }
      // 예상 못 한 오류도 요청마다 -32603 응답으로 돌려줘요.
      const safe = async (m, out) => { try { await handle(m, out); } catch (e) { if (m && m.id !== undefined && m.id !== null) fail(m.id, -32603, `Internal error: ${e.message}`, out); } };
      if (Array.isArray(msg)) { // 묶음 요청에는 응답도 배열 하나로 돌려줘요
        if (!msg.length) return fail(null, -32600, 'Invalid Request');
        const answers = [];
        for (const m of msg) await safe(m, (a) => answers.push(a));
        if (answers.length) send(answers);
        return;
      }
      await safe(msg, send);
    },
  };
}

export function serveStdio(input = process.stdin, output = process.stdout) {
  output.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); }); // 상대가 연결을 끊으면 조용히 끝내요
  const server = createServer((m) => output.write(`${JSON.stringify(m)}\n`));
  const rl = createInterface({ input, crlfDelay: Infinity });
  const pending = new Set();
  rl.on('line', (line) => { const p = server.receive(line).catch((e) => process.stderr.write(`motion-workshop: ${e.message}\n`)); pending.add(p); p.finally(() => pending.delete(p)); });
  return new Promise((res) => rl.on('close', async () => { await Promise.all(pending); res(); }));
}

const isMain = process.argv[1] && (/[\\/]mcp[\\/]server\.js$/.test(process.argv[1]) || process.argv[2] === 'mcp');
if (isMain) {
  process.stderr.write('motion-workshop MCP 서버가 준비됐어요 (stdio)\n');
  serveStdio();
}
