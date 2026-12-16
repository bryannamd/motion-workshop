import { mockProvider } from './mock.js';
import { openaiProvider } from './openai.js';
import { geminiProvider } from './gemini.js';

export const PROVIDERS = [openaiProvider, geminiProvider, mockProvider];
export const getProvider = (id) => PROVIDERS.find((p) => p.id === id);
export const listProviders = (cfg) => PROVIDERS.map((p) => ({ id: p.id, name: p.name, ready: !!p.ready(cfg), transparent: p.transparent }));
