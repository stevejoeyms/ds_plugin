// Debug probe: dump the real minutes DOM structure for a ready meeting.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
const log = readFileSync('.gate/e2e-host.out.log', 'utf8');
const url = log.match(/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?[^\s]+)$/m)?.[1];
const meetingId = process.argv[2];
if (!meetingId) throw new Error('pass meetingId');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const gate = page.getByRole('button', { name: 'Continue', exact: true });
  await gate.waitFor({ state: 'visible', timeout: 12000 }).then(() => gate.click()).catch(() => {});
  const preview = page.getByRole('dialog').filter({ hasText: '预览版' });
  await preview.waitFor({ state: 'visible', timeout: 4000 }).then(() => preview.getByRole('button', { name: '继续', exact: true }).click()).catch(() => {});
  await page.waitForTimeout(1500);
  const entry = page.getByRole('button', { name: '会议助手', exact: true }).first();
  await entry.waitFor({ state: 'visible', timeout: 30000 });
  if (!(await page.locator('[data-meeting-workspace]').isVisible())) await entry.click();
  const workspace = page.locator('[data-meeting-workspace]');
  await workspace.waitFor({ state: 'visible', timeout: 15000 });
  await workspace.locator('[data-meeting-id="' + meetingId + '"]').first().click();
  await page.waitForTimeout(1500);
  await workspace.getByRole('tab', { name: '会议纪要', exact: true }).click();
  await page.waitForTimeout(1500);
  const dump = await workspace.evaluate((ws) => {
    const minutes = ws.querySelectorAll('.mw-minutes');
    const info = { workspaceCount: document.querySelectorAll('[data-meeting-workspace]').length, minutesCount: minutes.length };
    const m = minutes[0];
    if (m) {
      info.sections = [...m.querySelectorAll(':scope > section')].map((s) => ({
        cls: s.className,
        h2: s.querySelector(':scope > h2')?.textContent ?? null,
        ulChildOfSection: !!s.querySelector(':scope > ul'),
        liCount: s.querySelectorAll('ul > li').length,
        firstLiHtml: (s.querySelector('ul > li')?.outerHTML ?? '').slice(0, 500),
      }));
      info.minutesChildren = [...m.children].map((c) => c.tagName + '.' + c.className);
      info.checkboxAll = m.querySelectorAll('input[type="checkbox"]').length;
      info.checkboxAria = m.querySelectorAll('input[type="checkbox"][aria-label^="审核："]').length;
      info.checkboxEnabled = m.querySelectorAll('input[type="checkbox"][aria-label^="审核："]:not(:checked)').length;
    }
    return info;
  });
  console.log(JSON.stringify(dump, null, 2));
  // Replay the repo's exact review locator chain and report per-stage counts.
  const minutesL = workspace.locator('.mw-minutes');
  const decisionSection = minutesL.locator('.mw-minutes > section').filter({ has: page.getByRole('heading', { level: 2, name: '决策', exact: true }) });
  const review = decisionSection.locator('ul > li > label > input[type="checkbox"][aria-label^="审核："]:enabled:not(:checked)').first();
  console.log(JSON.stringify({
    minutesCount: await minutesL.count(),
    decisionSectionCount: await decisionSection.count(),
    reviewCount: await decisionSection.locator('ul > li > label > input[type="checkbox"][aria-label^="审核："]:enabled:not(:checked)').count(),
    reviewAriaLabel: await review.getAttribute('aria-label', { timeout: 10000 }).catch((e) => 'FAIL: ' + String(e.message).split('\n')[0]),
    // Sub-stage diagnostics for the chained selector.
    chainSections: await minutesL.locator('.mw-minutes > section').count(),
    chainSectionsLoose: await minutesL.locator('section').count(),
    directSections: await workspace.locator('.mw-minutes > section').count(),
    directDecisions: await workspace.locator('section.mw-sec-decisions').count(),
    headingMatch: await workspace.locator('section.mw-sec-decisions').filter({ has: page.getByRole('heading', { level: 2, name: '决策', exact: true }) }).count(),
    headingMatchNoLevel: await workspace.locator('section.mw-sec-decisions').filter({ has: page.getByRole('heading', { name: '决策', exact: true }) }).count(),
    headingsAll: await page.getByRole('heading').evaluateAll((items) => items.map((i) => ({ tag: i.tagName, text: i.textContent?.trim(), level: i.getAttribute('aria-level') }))),
  }, null, 2));
} finally {
  await browser.close();
}
