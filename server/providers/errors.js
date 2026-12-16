// 서비스 오류를 사람이 읽을 말로 바꿉니다. 키나 요청 본문은 절대 메시지에 넣지 않아요.
export class ProviderError extends Error {
  constructor(message, status = 502) { super(message); this.name = 'ProviderError'; this.status = status; }
}
export async function fromResponse(name, r) {
  let detail = '';
  try { const d = await r.json(); detail = String((d.error && (d.error.message || d.error.status)) || d.message || '').slice(0, 200); } catch { /* 본문 없음 */ }
  const hint = r.status === 401 || r.status === 403 ? '키가 맞지 않거나 권한이 없어요'
    : r.status === 429 ? '요청이 너무 많거나 사용량을 다 썼어요. 잠시 뒤에 다시 해 주세요'
    : r.status === 400 ? '서비스가 요청을 받아 주지 않았어요' : '서비스에서 오류가 났어요';
  return new ProviderError(`${name}: ${hint} (${r.status})${detail ? ` - ${detail}` : ''}`, r.status === 429 ? 429 : 502);
}
