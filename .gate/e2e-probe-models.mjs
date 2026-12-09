// Read-only pre-check: dump the summary-model options the isolated host offers.
// Prints model route labels only (no credentials, no URL/token).
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
const log = readFileSync('.gate/e2e-host.out.log', 'utf8');
const url = log.match(/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?[^\s]+)$/m)?.[1];
if (!url) throw new Error('no url');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const gate = page.getByRole('button', { name: 'Continue', exact: true });
  await gate.waitFor({ state: 'visible', timeout: 12000 }).then(() => gate.click()).catch(() => {});
  await page.waitForTimeout(2500);
  const value = await page.evaluate(async () => {
    const r = await fetch('/api/meeting-workspace/settings', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', method: 'meeting-workspace/settings', rpcId: 'probe-models', payload: {} }),
    });
    return (await r.json())?.result?.value;
  });
  const models = (value?.models ?? []).map((m) => m.provider + ' / ' + m.model);
  console.log(JSON.stringify({
    modelCount: models.length,
    models,
    current: { provider: value?.settings?.summaryProvider ?? '', model: value?.settings?.summaryModel ?? '' },
    asrProviders: (value?.asrProviders ?? []).map((p) => p.id),
  }, null, 2));
} finally {
  await browser.close();
}
