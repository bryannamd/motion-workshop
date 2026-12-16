// 브라우저로 실제 화면을 열어 처음부터 끝까지 써 보는 시험입니다.
// 준비: npm i -D playwright && npx playwright install chromium
// 실행: npm run test:e2e   (다른 Chrome을 쓰려면 CHROME_PATH=/경로/chrome)
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { startServer } from '../../server/server.js';
import { readConfig } from '../../server/config.js';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')); } catch {
  console.log('playwright가 없어서 브라우저 시험을 건너뜁니다. (npm i -D playwright && npx playwright install chromium)');
  process.exit(0);
}

const cfg = { ...readConfig({}), port: 0 }; // 키 없이, 연습용 생성기만
const server = await startServer({ cfg, log: {} });
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
let failed = 0;

async function step(name, fn) {
  const page = await browser.newPage({ viewport: { width: 1300, height: 1400 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  try {
    await page.goto(base + '/');
    await page.waitForFunction(() => window.__studio?.S.built && window.__studio.S.ai.info, null, { timeout: 30000 });
    await fn(page);
    assert.deepEqual(errors, [], '콘솔 오류가 없어야 해요');
    console.log(`ok - ${name}`);
  } catch (e) { failed++; console.log(`not ok - ${name}\n  ${e.message.split('\n').join('\n  ')}`); }
  await page.close();
}

const pickEyes = async (page) => {
  await page.selectOption('#provider', 'mock');
  const i = await page.evaluate(() => __studio.S.layers.findIndex((L) => L.motion === 'blink'));
  assert.ok(i >= 0, '샘플에 눈 부위가 있어야 해요');
  await page.locator(`.layer[data-i="${i}"] button[data-a="sel"]`).click();
  return i;
};
const waitCands = (page, kind) => page.waitForFunction((k) => __studio.S.ai.job?.kind === k && __studio.S.ai.cands.length > 0 && !__studio.S.ai.busy, kind, { timeout: 90000 });

await step('샘플 캐릭터가 열리고 움직임이 그려짐', async (page) => {
  const d = await page.evaluate(() => {
    const { S, render } = __studio, c = document.createElement('canvas'); c.width = S.W; c.height = S.H;
    const ctx = c.getContext('2d'), a = []; for (const u of [0, 0.25]) { ctx.clearRect(0, 0, S.W, S.H); render(ctx, u, null); a.push(c.toDataURL()); }
    return { layers: S.layers.length, differ: a[0] !== a[1], base: !!S.baseFill };
  });
  assert.equal(d.layers, 4); assert.ok(d.differ, '시간이 지나면 그림이 달라져야 해요'); assert.ok(d.base, '따로 그린 몸 그림을 써야 해요');
});

await step('AI 눈 감기 프레임: 엉뚱한 후보는 걸러지고 좋은 후보를 채택', async (page) => {
  const i = await pickEyes(page);
  await page.locator('#aiFrame').click();
  await waitCands(page, 'frame');
  const v = await page.evaluate(() => __studio.S.ai.cands.map((c) => c.result.verdict));
  assert.deepEqual(v, ['pass', 'fail']);
  page.once('dialog', (d) => d.dismiss()); // 걸러진 후보는 한 번 더 묻고, 아니라고 하면 쓰지 않아요
  await page.locator('.cand[data-i="1"] button[data-a="use"]').click();
  assert.equal(await page.evaluate(() => __studio.S.ai.cands[1].state), 'new');
  for (const mode of ['orig', 'cand', 'raw', 'diff', 'mix']) await page.selectOption('#cmpMode', mode);
  await page.locator('.cand[data-i="0"] button[data-a="use"]').click();
  await page.waitForFunction((j) => __studio.S.layers[j].frames.length === 1, i);
  const L = await page.evaluate((j) => { const L = __studio.S.layers[j]; return { motion: L.motion, mode: L.frameMode }; }, i);
  assert.deepEqual(L, { motion: 'none', mode: 'flash' });
});

await step('모든 후보가 걸러지면 한 번 더 자동으로 만듦', async (page) => {
  let calls = 0;
  await page.route('**/api/generate', async (route) => {
    calls++;
    const r = await route.fetch(); const d = await r.json();
    d.candidates = d.candidates.filter((_, k) => k % 2 === 1); // 엉뚱한 후보만 남김
    await route.fulfill({ response: r, json: d });
  });
  await pickEyes(page);
  await page.locator('#aiFrame').click();
  await page.waitForFunction(() => !__studio.S.ai.busy && __studio.S.ai.cands.length > 0, null, { timeout: 90000 });
  await page.waitForTimeout(300);
  assert.equal(calls, 2, '처음 + 자동 다시 만들기 한 번');
  assert.match(await page.textContent('#aiMsg'), /통과한 후보가 없어요|다시/);
});

await step('후보를 받은 뒤 부위가 지워지면 엉뚱한 곳에 붙지 않음', async (page) => {
  const i = await pickEyes(page);
  await page.locator('#aiFrame').click();
  await waitCands(page, 'frame');
  const before = await page.evaluate((j) => { const L = __studio.S.layers[j]; __studio.S.layers.splice(j, 1); __studio.build(); return __studio.S.layers.map((x) => (x.frames || []).length); }, i);
  await page.locator('.cand[data-i="0"] button[data-a="use"]').click();
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => __studio.S.layers.map((x) => (x.frames || []).length));
  assert.deepEqual(after, before); assert.match(await page.textContent('#aiMsg'), /쓸 수 없어요/);
});

await step('멈추기를 누르면 다시 만들지 않고, 만드는 중에는 다시 만들기를 못 누름', async (page) => {
  let calls = 0;
  await page.route('**/api/generate', async (route) => { calls++; await new Promise((r) => setTimeout(r, 1500)); await route.continue().catch(() => {}); });
  await pickEyes(page);
  await page.locator('#aiFrame').click();
  await page.waitForFunction(() => __studio.S.ai.busy);
  assert.equal(await page.locator('#aiFrame').isDisabled(), true);
  await page.locator('#aiCancel').click();
  await page.waitForFunction(() => !__studio.S.ai.busy, null, { timeout: 10000 });
  await page.waitForTimeout(2000);
  assert.equal(calls, 1); assert.match(await page.textContent('#aiMsg'), /멈췄어요/);
});

await step('몸 빈자리 AI 채우기', async (page) => {
  await page.selectOption('#provider', 'mock');
  await page.locator('#aiFill').click();
  await waitCands(page, 'fill');
  assert.equal(await page.evaluate(() => __studio.S.ai.cands[0].result.verdict), 'pass');
});

await step('앱용 내보내기 (WebP, 스프라이트 시트, SVG, 작업 파일)', async (page) => {
  await page.selectOption('#size', '256');
  const ex = await page.evaluate(async () => {
    const { exportSvg, exportWebp, exportSheet, projectData } = __studio;
    const svg = await exportSvg().text(), w = await exportWebp(), sh = await exportSheet();
    const head = new Uint8Array(await w.slice(0, 16).arrayBuffer());
    return { svg: svg.startsWith('<svg'), webp: String.fromCharCode(...head.slice(8, 12)), meta: JSON.parse(await sh.json.text()), proj: projectData().app };
  });
  assert.ok(ex.svg); assert.equal(ex.webp, 'WEBP'); assert.equal(ex.proj, 'motion-workshop');
  assert.ok(ex.meta.frameCount > 10); assert.ok(Math.max(ex.meta.frameSize.w, ex.meta.frameSize.h) === 256);
});

await browser.close();
server.close();
console.log(failed ? `\n${failed}개 실패` : '\n모두 통과');
process.exit(failed ? 1 : 0);
