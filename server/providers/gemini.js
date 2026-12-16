// 꺼 둠: 움직임 공방은 MCP 전용이라 그림은 부르는 AI가 직접 그려요. 이 API 키 방식은 providers/index.js(검토는 server.js)에서 불러오지 않아요.
// Google Gemini 그림 모델. 마스크를 직접 받지 않아서, 바꿀 곳을 분홍색으로 칠한 안내 그림을 함께 보냅니다.
// 투명 배경을 만들지 못하므로 흰 배경으로 받아 화면에서 지웁니다.
import { parseDataUrl, toDataUrl } from '../png.js';
import { fromResponse, ProviderError } from './errors.js';

/** 응답 모양이 조금 달라도 그림 데이터를 찾아냅니다. */
export function findImages(d) {
  const out = [];
  const take = (o) => {
    if (!o || typeof o !== 'object') return;
    const data = o.data || o.bytesBase64Encoded, mime = o.mime_type || o.mimeType || 'image/png';
    if (typeof data === 'string' && /^image\/(png|jpeg|webp)$/.test(mime)) out.push({ data, mime });
  };
  take(d.output_image);
  for (const o of d.outputs || d.output || []) if (o && (o.type === 'image' || o.mime_type || o.mimeType)) take(o);
  for (const c of d.candidates || []) for (const p of (c.content && c.content.parts) || []) take(p.inlineData || p.inline_data);
  return out;
}

export const geminiProvider = {
  id: 'gemini', name: 'Google Gemini 그림', transparent: false,
  ready: (cfg) => !!cfg.gemini.key,
  async generate({ image, hint, prompt, n }, { cfg, fetch = globalThis.fetch, signal }) {
    const img = parseDataUrl(image).buf.toString('base64'), hi = parseDataUrl(hint).buf.toString('base64');
    const body = {
      model: cfg.gemini.model,
      input: [
        { type: 'text', text: `${prompt}\nThe first image is the character. The second image shows the area to change in pink; do not draw any pink in the result. Use a plain white background.` },
        { type: 'image', mime_type: 'image/png', data: img },
        { type: 'image', mime_type: 'image/png', data: hi },
      ],
      response_format: { type: 'image', aspect_ratio: '1:1', image_size: '1K' },
    };
    const one = async () => {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.gemini.key }, body: JSON.stringify(body), signal,
      });
      if (!r.ok) throw await fromResponse('Gemini', r);
      const found = findImages(await r.json());
      if (!found.length) throw new ProviderError('Gemini: 그림을 받지 못했어요 (안전 필터에 걸렸을 수 있어요)');
      return toDataUrl(Buffer.from(found[0].data, 'base64'), found[0].mime);
    };
    // 하나가 실패해도 성공한 그림은 살려요. 모두 실패했을 때만 오류.
    const all = await Promise.allSettled([...Array(n)].map(one));
    const ok = all.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    if (!ok.length) throw all[0].reason;
    return ok;
  },
};
