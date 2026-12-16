// 꺼 둠: 움직임 공방은 MCP 전용이라 그림은 부르는 AI가 직접 그려요. 이 API 키 방식은 providers/index.js(검토는 server.js)에서 불러오지 않아요.
// OpenAI 그림 편집(images/edits). 마스크를 받아 고른 곳만 다시 그리고, 투명 배경 PNG를 돌려줘요.
import { parseDataUrl, toDataUrl } from '../png.js';
import { fromResponse, ProviderError } from './errors.js';

export const openaiProvider = {
  id: 'openai', name: 'OpenAI 그림 편집', transparent: true,
  ready: (cfg) => !!cfg.openai.key,
  async generate({ image, mask, prompt, n }, { cfg, fetch = globalThis.fetch, signal }) {
    const fd = new FormData();
    fd.append('model', cfg.openai.model);
    fd.append('prompt', prompt);
    fd.append('n', String(n));
    fd.append('size', '1024x1024');
    fd.append('quality', cfg.openai.quality);
    fd.append('background', 'transparent');
    fd.append('output_format', 'png');
    fd.append('image', new Blob([parseDataUrl(image).buf], { type: 'image/png' }), 'image.png');
    fd.append('mask', new Blob([parseDataUrl(mask).buf], { type: 'image/png' }), 'mask.png');
    const r = await fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { authorization: `Bearer ${cfg.openai.key}` }, body: fd, signal });
    if (!r.ok) throw await fromResponse('OpenAI', r);
    const d = await r.json();
    const out = (d.data || []).map((x) => x && x.b64_json).filter(Boolean).map((b) => toDataUrl(Buffer.from(b, 'base64')));
    if (!out.length) throw new ProviderError('OpenAI: 그림을 받지 못했어요');
    return out;
  },
};
