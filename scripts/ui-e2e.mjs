// Legacy right-sidebar probe. Current acceptance: ui-workspace-e2e.mjs.
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const log = readFileSync(process.argv[2], 'utf8');
const url = log.match(/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?\S+)$/m)?.[1];
const audio = process.argv[3];
if (!audio) throw new Error('Pass an isolated host log and a synthetic WAV path.');
mkdirSync('.gate', {recursive:true});
const out = 'mvp-evidence';
const phase = [];
mkdirSync('mvp-evidence', {recursive:true});
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
page.on('pageerror', (e) => phase.push('pageerror:' + String(e).slice(0, 160)));
const body = () => page.evaluate(() => document.body.innerText || '');
const clickText = (t) => page.evaluate((text) => {
  const el = [...document.querySelectorAll('[role=button],button')].find((n) => (n.textContent || '').trim() === text);
  if (!el) return 'missing'; el.click(); return 'clicked';
}, t);
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(25000);
await clickText('Continue');
await page.waitForTimeout(1200);
phase.push('session:' + await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role=button],button')].find((n) => (n.textContent || '').trim().startsWith('New Session'));
  if (!el) return 'missing'; el.click(); return 'clicked';
}));
await page.waitForTimeout(4000);
await page.evaluate(() => {
  const el = [...document.querySelectorAll('*')].find((n) => (n.getAttribute('aria-label') || '') === 'Open right sidebar');
  if (el) el.click();
});
await page.waitForTimeout(2500);
await page.mouse.click(1205, 518);
await page.waitForTimeout(4000);
await page.screenshot({ path: out + '/ui-25-panel.png' });
const input = page.locator('input[type=file][accept*=".wav"]');
phase.push('input:' + await input.count());
if (await input.count()) {
  await input.first().setInputFiles(audio);
  phase.push('uploaded');
  for (let i = 0; i < 72; i++) {
    await page.waitForTimeout(5000);
    const t = await body();
    if (t.includes('待审核') || t.includes('处理失败') || t.includes('纪要生成失败')) { phase.push('settled@' + i * 5 + 's'); break; }
  }
  await page.screenshot({ path: out + '/ui-26-minutes.png' });
  phase.push('minutes:' + (await body()).includes('决策'));
  const pending = page.waitForEvent('download', { timeout: 20000 }).catch(() => null);
  phase.push('approve:' + await page.evaluate(() => {
    const el = [...document.querySelectorAll('[role=button],button')].find((n) => (n.textContent || '').includes('确认审核并下载'));
    if (!el) return 'missing'; el.click(); return 'clicked';
  }));
  const file = await pending;
  if (file) { await file.saveAs('mvp-evidence/downloaded-BRD-UAT.md'); phase.push('download:' + file.suggestedFilename()); }
  else phase.push('download:none');
  await page.screenshot({ path: out + '/ui-27-after-download.png' });
}
writeFileSync('.gate/ui-e2e-final.json', JSON.stringify({ phase }, null, 2));
console.log(JSON.stringify({ phase }, null, 2));
await browser.close();
