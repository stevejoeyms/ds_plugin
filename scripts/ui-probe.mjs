// Legacy right-sidebar probe. Current acceptance: ui-workspace-e2e.mjs.
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync } from 'node:fs';
const log = readFileSync(process.argv[2], 'utf8');
const url = log.match(/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?\S+)$/m)?.[1];
mkdirSync('mvp-evidence', {recursive:true});
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const phase = [];
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(25000);
const clickText = (t) => page.evaluate((text) => {
  const el = [...document.querySelectorAll('[role=button],button')].find((n) => (n.textContent || '').trim() === text);
  if (!el) return 'missing';
  el.click(); return 'clicked';
}, t);
phase.push('continue:' + await clickText('Continue'));
await page.waitForTimeout(1200);
await page.keyboard.press('Escape');
phase.push('newSession:' + await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role=button],button')].find((n) => (n.textContent || '').trim().startsWith('New Session'));
  if (!el) return 'missing'; el.click(); return 'clicked';
}));
await page.waitForTimeout(4000);
phase.push('sidebarOpen:' + await page.evaluate(() => {
  const el = [...document.querySelectorAll('*')].find((n) => (n.getAttribute('aria-label') || '') === 'Open right sidebar');
  if (!el) return 'already/missing'; el.click(); return 'clicked';
}));
await page.waitForTimeout(2500);
await page.mouse.click(1205, 518);
await page.waitForTimeout(4000);
await page.screenshot({ path: 'mvp-evidence/ui-24-card-click.png' });
phase.push('inputs:' + await page.locator('input[type=file]').count());
phase.push('text:' + (await page.evaluate(() => document.body.innerText)).slice(-260));
console.log(JSON.stringify({ phase }, null, 2));
await browser.close();
