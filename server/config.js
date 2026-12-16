// 설정은 환경 변수나 프로젝트 맨 위의 .env 파일에서 읽어요. .env는 git에 올라가지 않습니다(.gitignore).
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 아주 단순한 .env 읽기: KEY=VALUE 한 줄씩, #은 주석. 이미 있는 환경 변수는 덮어쓰지 않습니다. */
export function loadDotEnv(path = join(ROOT, '.env'), env = process.env) {
  if (!existsSync(path)) return false;
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim(); if (!line || line.startsWith('#')) continue;
    const m = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line); if (!m) continue;
    let v = m[2]; if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    if (env[m[1]] === undefined) env[m[1]] = v;
  }
  return true;
}

export function readConfig(env = process.env) {
  const s = (k, d = '') => (env[k] || d).trim();
  return {
    host: s('MW_HOST', '127.0.0.1'), // 일반 HOST 변수는 일부러 쓰지 않아요(다른 프로그램이 정해 둔 값으로 네트워크에 열리지 않게)
    port: Number(s('MW_PORT', s('PORT', '5173'))) || 5173,
    // MCP 전용으로 바꾸면서 그림 생성·검토 API 키는 읽지 않아요. 그림과 검토는 부르는 AI가 해요.
    // openai: { key: s('OPENAI_API_KEY'), model: s('OPENAI_IMAGE_MODEL', 'gpt-image-2.5-sunburst'), quality: s('OPENAI_IMAGE_QUALITY', 'medium') },
    // gemini: { key: s('GEMINI_API_KEY'), model: s('GEMINI_IMAGE_MODEL', 'gemini-nano-banana-2.1') },
    // anthropic: { key: s('ANTHROPIC_API_KEY'), model: s('REVIEW_MODEL', 'claude-sonnet-5-5') },
    mock: s('MOCK_PROVIDER', 'on') !== 'off',
  };
}
