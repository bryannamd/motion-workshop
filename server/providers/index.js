// MCP 전용: 그림은 움직임 공방을 부르는 AI(클로드 코드, 코덱스, agy 등)가 직접 그려요.
// 그림 생성 API 키 방식(OpenAI, Gemini)은 꺼 두었어요. 다시 쓰려면 아래 두 줄과 PROVIDERS 주석을 풀고 config.js의 키 설정도 풀어 주세요.
import { mockProvider } from './mock.js';
// import { openaiProvider } from './openai.js';
// import { geminiProvider } from './gemini.js';

// export const PROVIDERS = [openaiProvider, geminiProvider, mockProvider];
export const PROVIDERS = [mockProvider];
export const getProvider = (id) => PROVIDERS.find((p) => p.id === id);
export const listProviders = (cfg) => PROVIDERS.map((p) => ({ id: p.id, name: p.name, ready: !!p.ready(cfg), transparent: p.transparent }));
