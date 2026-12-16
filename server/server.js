// 움직임 공방 로컬 서버. 화면 파일을 보여 주고, AI 그림 요청을 서비스에 대신 전달해요.
// API 키는 이 서버 안에만 있고 브라우저로는 보내지 않습니다. 기본으로 내 컴퓨터(127.0.0.1)에서만 열려요.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, loadDotEnv, readConfig } from './config.js';
import { getProvider, listProviders } from './providers/index.js';
import { buildPrompt } from './prompt.js';
import { parseDataUrl } from './png.js';
import { judgeWithClaude, sdkInstalled } from './review/claude.js';

const WEB = join(ROOT, 'web');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; media-src blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const MAX_BODY = 32 * 1024 * 1024;
const KINDS = new Set(['fill', 'frame']);

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body), data = isBuf ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': isBuf ? headers['content-type'] : 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store', ...headers,
  });
  res.end(data);
}

/** 다른 웹사이트가 내 컴퓨터의 이 서버(와 키)를 몰래 쓰지 못하게 막습니다. */
export function checkRequestOrigin(req, cfg) {
  const host = String(req.headers.host || '');
  const hostName = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const allowedHosts = new Set(['localhost', '127.0.0.1', '::1', cfg.host]);
  if (!allowedHosts.has(hostName)) throw new HttpError(403, '허용되지 않은 주소예요');
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}`) throw new HttpError(403, '다른 사이트에서 온 요청은 받지 않아요');
}

async function readJson(req) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'JSON으로 보내 주세요');
  const parts = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > MAX_BODY) throw new HttpError(413, '보낸 그림이 너무 커요'); parts.push(c); }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new HttpError(400, 'JSON이 아니에요'); }
}

function validateGenerate(b, cfg) {
  if (!b || typeof b !== 'object') throw new HttpError(400, '요청이 비었어요');
  const p = getProvider(b.provider);
  if (!p) throw new HttpError(400, '모르는 그림 서비스예요');
  if (!p.ready(cfg)) throw new HttpError(400, `${p.name}의 키가 설정되지 않았어요`);
  if (!KINDS.has(b.kind)) throw new HttpError(400, '할 일이 맞지 않아요');
  const n = Math.max(1, Math.min(4, Math.round(+b.n || 1)));
  for (const k of ['image', 'mask', 'hint']) { try { parseDataUrl(b[k]); } catch { throw new HttpError(400, `${k} 그림이 PNG가 아니에요`); } }
  if (b.kind === 'frame' && !String(b.request || '').trim()) throw new HttpError(400, '바꿀 모습을 알려 주세요');
  const parts = (Array.isArray(b.parts) ? b.parts : []).slice(0, 12).map((s) => String(s).slice(0, 30));
  return { p, req: { kind: b.kind, request: String(b.request || '').slice(0, 200), parts, image: b.image, mask: b.mask, hint: b.hint, n } };
}

/** 브라우저가 연결을 끊으면(멈추기) 그림 서비스 요청도 함께 멈춰서 돈이 나가지 않게 합니다. 3분이 넘어도 멈춰요. */
function requestSignal(res) {
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  return AbortSignal.any([ac.signal, AbortSignal.timeout(180_000)]);
}

export function createApp({ cfg = readConfig(), fetch = globalThis.fetch, claudeClient = null, log = console } = {}) {
  const reviewReady = async () => !!claudeClient || (!!cfg.anthropic.key && (await sdkInstalled()));
  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      checkRequestOrigin(req, cfg);
      if (url.pathname.startsWith('/api/')) {
        if (req.method === 'GET' && url.pathname === '/api/providers') {
          return send(res, 200, { providers: listProviders(cfg), review: { ready: await reviewReady(), model: cfg.anthropic.model } });
        }
        if (req.method !== 'POST') throw new HttpError(405, '이 주소는 POST만 받아요');
        const body = await readJson(req);
        if (url.pathname === '/api/generate') {
          const { p, req: r } = validateGenerate(body, cfg);
          const prompt = buildPrompt(r);
          const t0 = Date.now();
          const candidates = await p.generate({ ...r, prompt }, { cfg, fetch, signal: requestSignal(res) });
          log.info?.(`[generate] ${p.id} ${r.kind} n=${r.n} → ${candidates.length}개 (${Date.now() - t0}ms)`);
          return send(res, 200, { provider: p.id, transparent: p.transparent, candidates });
        }
        if (url.pathname === '/api/review') {
          if (!(await reviewReady())) return send(res, 200, { available: false, reason: cfg.anthropic.key ? '@anthropic-ai/sdk가 설치되지 않았어요 (npm install)' : 'ANTHROPIC_API_KEY가 없어요' });
          for (const k of ['original', 'candidate', 'hint']) { try { parseDataUrl(body[k]); } catch { throw new HttpError(400, `${k} 그림이 PNG가 아니에요`); } }
          if (!KINDS.has(body.kind)) throw new HttpError(400, '할 일이 맞지 않아요');
          const parts = (Array.isArray(body.parts) ? body.parts : []).slice(0, 12).map((s) => String(s).slice(0, 30));
          const r = await judgeWithClaude({ kind: body.kind, request: String(body.request || '').slice(0, 200), parts, original: body.original, candidate: body.candidate, hint: body.hint }, { cfg, client: claudeClient, signal: requestSignal(res) });
          return send(res, 200, r);
        }
        throw new HttpError(404, '없는 주소예요');
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '읽기만 할 수 있어요');
      let path;
      try { path = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, '주소가 이상해요'); }
      if (path.includes('\0')) throw new HttpError(400, '주소가 이상해요');
      if (path.endsWith('/')) path += 'index.html';
      const file = normalize(join(WEB, path));
      if (!file.startsWith(WEB + sep)) throw new HttpError(403, '볼 수 없는 파일이에요');
      const st = await stat(file).catch(() => null);
      if (!st || !st.isFile()) throw new HttpError(404, '없는 파일이에요');
      const data = await readFile(file);
      return send(res, 200, req.method === 'HEAD' ? Buffer.alloc(0) : data, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'content-security-policy': CSP, 'cache-control': 'no-cache' });
    } catch (e) {
      const status = e.status && e.status >= 400 && e.status < 600 ? e.status : e.name === 'TimeoutError' ? 504 : 500;
      if (status >= 500) log.error?.(`[error] ${e.name || 'Error'} ${status}${e instanceof HttpError || e.name === 'ProviderError' ? `: ${e.message}` : ''}`);
      // 예상하지 못한 오류(500)의 원래 메시지는 내보내지 않아요. 키 같은 값이 섞여 있을 수 있어서요.
      const msg = status === 504 ? '그림 서비스가 너무 오래 걸려요. 다시 해 주세요' : status === 500 ? '서버 오류예요. 터미널 창을 확인해 주세요' : e.message || '서버 오류예요';
      if (!res.headersSent) send(res, status, { error: msg });
      else res.end();
    }
  };
}

export function startServer(opts = {}) {
  const cfg = opts.cfg || readConfig();
  const server = http.createServer(createApp({ ...opts, cfg }));
  return new Promise((ok) => server.listen(cfg.port, cfg.host, () => ok(server)));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  loadDotEnv();
  const cfg = readConfig();
  const server = await startServer({ cfg });
  const ready = listProviders(cfg).filter((p) => p.ready).map((p) => p.name);
  if (!['127.0.0.1', 'localhost', '::1'].includes(cfg.host)) console.warn(`주의: ${cfg.host}에서 열었어요. 같은 네트워크의 다른 기기도 이 서버(와 API 키)를 쓸 수 있어요.`);
  console.log(`움직임 공방: http://${cfg.host === '0.0.0.0' ? 'localhost' : cfg.host}:${server.address().port}`);
  console.log(`쓸 수 있는 그림 서비스: ${ready.join(', ') || '없음'}${cfg.anthropic.key ? ' / AI 검토 켜짐' : ''}`);
}
