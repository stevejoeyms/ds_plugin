import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
const log = readFileSync('.gate/e2e-host.out.log', 'utf8');
const url = log.match(/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?[^\s]+)$/m)?.[1];
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(4000);
await page.getByRole('button', { name: '会议助手', exact: true }).first().click();
await page.waitForTimeout(2500);
const ws = page.locator('[data-meeting-workspace]');
const rows = await ws.locator('[data-meeting-id]').evaluateAll(items => items.map(x => ({ id: x.dataset.meetingId, text: x.textContent.slice(0, 90) })));
const latest = rows[0];
const rpc = async (method, payload) => await page.evaluate(async ({ method, payload }) => {
  const r = await fetch('/api/meeting-workspace/' + method, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', method: 'meeting-workspace/' + method, rpcId: 'probe-' + Math.random(), payload }),
  });
  return (await r.json())?.result?.value;
}, { method, payload });
const got = await rpc('get', { id: latest.id });
console.log(JSON.stringify({ latest, status: got?.status, error: got?.error, settings: (await rpc('settings', {}))?.settings }, null, 2));
await browser.close();
