// Run C follow-ups after the AMI artifact reached ready with real glm-5.3-flash:
//  Mode A (--evidence-ami): on the persisted AMI meeting, run the 00:10 evidence
//      seek, defect-D1 observation, private transport and muted-playback checks
//      (no review checkboxes exist because the real artifact honestly contains
//      zero evidence-backed decisions/action items).
//  Mode B (--fixture): import tests/golden/requirements_review_transcript.txt,
//      summarize with the SAME real glm-5.3-flash route, then run the repo's
//      review->handoff contract (requires an artifact that has decisions).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

async function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try { return require('playwright-core'); } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' || !process.env.APPDATA) throw error;
  }
  return import(pathToFileURL(join(process.env.APPDATA, 'npm', 'node_modules', '@playwright', 'cli', 'node_modules', 'playwright-core', 'index.mjs')).href);
}

const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const log = readFileSync(resolve(option('--log')), 'utf8');
const url = log.match(/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?[^\s]+)$/m)?.[1];
const hostOrigin = url ? new URL(url).origin : '';
if (!url) throw new Error('no url');
const mode = args.includes('--evidence-ami') ? 'A' : (args.includes('--fixture') ? 'B' : null);
if (!mode) throw new Error('Pass --evidence-ami or --fixture.');
mkdirSync('mvp-evidence', { recursive: true });
const { chromium } = await loadPlaywright();
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext();
const page = await context.newPage();
const evidence = [];
const timeline = [];
const attempts = [];
const rpc = (method, payload = {}) => page.evaluate(async ({ method, payload }) => {
  const r = await fetch('/api/meeting-workspace/' + method, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', method: 'meeting-workspace/' + method, rpcId: 'runc2-' + Math.random().toString(36).slice(2), payload }),
  });
  return (await r.json())?.result?.value;
}, { method, payload });

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const continueGate = page.getByRole('button', { name: 'Continue', exact: true });
  await continueGate.waitFor({ state: 'visible', timeout: 12000 }).then(() => continueGate.click()).catch(() => {});
  const preview = page.getByRole('dialog').filter({ hasText: '预览版' });
  await preview.waitFor({ state: 'visible', timeout: 4000 }).then(() => preview.getByRole('button', { name: '继续', exact: true }).click()).catch(() => {});
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  const workspaceSelector = '[data-meeting-workspace]';
  const entry = page.getByRole('button', { name: '会议助手', exact: true }).first();
  const openMeeting = async () => {
    await entry.waitFor({ state: 'visible', timeout: 30000 });
    const starter = page.getByRole('dialog').filter({ hasText: 'Get started' });
    await starter.waitFor({ state: 'visible', timeout: 5000 }).then(() => starter.getByRole('button', { name: /close/i }).click()).catch(() => {});
    if (!(await page.locator(workspaceSelector).isVisible())) await entry.click();
  };
  await openMeeting();
  const workspace = page.locator('[data-meeting-workspace]');
  await workspace.waitFor({ state: 'visible', timeout: 15000 });

  const saved = await rpc('settings', {});
  evidence.push('settings check: allowTranscriptUpload=' + saved?.settings?.allowTranscriptUpload + ' route=' + saved?.settings?.summaryProvider + '/' + saved?.settings?.summaryModel);
  if (!/glm/i.test(saved?.settings?.summaryModel ?? '')) throw new Error('Expected the glm-5.3-flash route to stay fixed in settings.');

  if (mode === 'A') {
    // After summarization the list row shows the artifact title, not the
    // filename; prefer the persisted meeting id from the Run C result.
    const amiId = option('--meeting-id') ?? '';
    const row = amiId
      ? workspace.locator('[data-meeting-id="' + amiId + '"]').first()
      : workspace.locator('[data-meeting-id]').filter({ hasText: /ami-es2002a-first-minute|Kickoff Meeting/ }).first();
    await row.waitFor({ state: 'visible', timeout: 30000 });
    await row.click();
    await workspace.getByRole('button', { name: '分栏对照', exact: true }).click();
    await workspace.getByRole('tab', { name: '会议纪要', exact: true }).click();
    const summaryEvidence = workspace.locator('.mw-minutes li').filter({ has: workspace.locator('button[title="查看证据"]') });
    let summarySeek = null;
    for (let i = 0; i < await summaryEvidence.count(); i++) { const rowEl = summaryEvidence.nth(i); const button = rowEl.locator('button[title="查看证据"]'); const stamp = (await button.innerText()).trim(); if (/^00:10(?:\s*[-–—]|$)/.test(stamp)) { summarySeek = button; break; } }
    let summaryEvidenceOpened = false;
    if (summarySeek) { await summarySeek.click(); summaryEvidenceOpened = true; }
    else { await workspace.getByRole('tab', { name: '转写原文', exact: true }).click(); const seek = workspace.locator('button[title="定位到 00:10"]'); await seek.waitFor({ state: 'visible', timeout: 15000 }); await seek.click(); }
    let audioScope = workspace.locator('.mw-playback');
    const split = workspace.locator('aside[aria-label="分栏对照"]');
    if (summaryEvidenceOpened) { await split.waitFor({ state: 'visible', timeout: 15000 }); audioScope = split.locator('.mw-playback'); }
    const highlight = audioScope.locator('.mw-highlight');
    await highlight.waitFor({ state: 'visible', timeout: 15000 });
    if (!(await highlight.innerText()).includes('00:10')) throw new Error('00:10 transcript evidence was not highlighted.');
    const player = audioScope.locator('audio[aria-label="播放原声"]');
    await player.waitFor({ state: 'attached', timeout: 15000 });
    const audioHiddenByUa = await player.evaluate((a) => getComputedStyle(a).display === 'none');
    if (!audioHiddenByUa) throw new Error('Expected UA-hidden audio (defect D1 premise) not observed.');
    evidence.push('defect D1 observed: automation audio display:none under Chrome UA (controls attribute missing)');
    const route = await player.evaluate(async (a) => { const full = await fetch(a.currentSrc); const ranged = await fetch(a.currentSrc, { headers: { Range: 'bytes=0-63' } }); return { origin: new URL(a.currentSrc).origin, path: new URL(a.currentSrc).pathname, full: full.status, type: full.headers.get('content-type'), cache: full.headers.get('cache-control'), acceptRanges: full.headers.get('accept-ranges'), range: ranged.status, contentRange: ranged.headers.get('content-range') } });
    if (route.origin !== hostOrigin || !route.path.endsWith('/api/meeting-workspace/media') || route.full !== 200 || route.type !== 'audio/wav' || !route.cache?.includes('private') || !route.cache?.includes('no-store') || route.acceptRanges !== 'bytes' || route.range !== 206 || !route.contentRange) throw Error('Private audio transport: ' + JSON.stringify(route));
    await page.waitForFunction(() => { const a = document.querySelector('[data-meeting-workspace] .mw-playback audio[aria-label="播放原声"]'); return a && a.readyState >= 1 && !a.seeking && Math.abs(a.currentTime - 10) < 0.25 && a.paused }, null, { timeout: 15000 });
    await player.evaluate(async (a) => { a.muted = true; await a.play() });
    await page.waitForFunction(() => { const a = document.querySelector('[data-meeting-workspace] .mw-playback audio[aria-label="播放原声"]'); return a && !a.paused && a.muted && a.currentTime > 10.1 }, null, { timeout: 10000 });
    await player.evaluate((a) => a.pause());
    evidence.push('00:10 evidence seek and muted original-audio playback verified via private same-origin WAV route');
    await page.screenshot({ path: 'mvp-evidence/e2e-run-c-ami-evidence.png' });
    writeFileSync('mvp-evidence/e2e-run-c2-mode-a-result.json', JSON.stringify({ result: 'passed', mode: 'A', evidence }, null, 2));
    console.log(JSON.stringify({ result: 'passed', mode: 'A', evidence }, null, 2));
  } else {
    // Mode B: golden fixture through the real glm-5.3-flash route; or reuse an
    // already-ready artifact via --reuse-meeting (review state persists server-side).
    const reuseId = option('--reuse-meeting');
    let meetingId;
    if (reuseId) {
      meetingId = reuseId;
      const rowEl = workspace.locator('[data-meeting-id="' + meetingId + '"]').first();
      await rowEl.waitFor({ state: 'visible', timeout: 30000 });
      await rowEl.click();
      // A prior partial run may have persisted review state; retry clears it
      // (service.js retry resets review=null) and re-summarizes with the same
      // fixed glm-5.3-flash route, keeping the repo contract count 0→1.
      await rpc('retry', { id: meetingId });
      evidence.push('reused persisted meeting ' + meetingId + '; retry cleared review state and re-summarizes with the same real glm-5.3-flash route');
    } else {
    const transcript = resolve(option('--text') ?? 'tests/golden/requirements_review_transcript.txt');
    const importInput = workspace.locator('input[type="file"][name="meetingImport"]');
    await importInput.waitFor({ state: 'attached', timeout: 15000 });
    const filename = transcript.split(/[\\/]/).at(-1);
    const existing = new Set(await workspace.locator('[data-meeting-id]').evaluateAll((items) => items.map((x) => x.dataset.meetingId)));
    await importInput.setInputFiles(transcript);
    const fresh = await page.waitForFunction(({ existing, filename }) => Array.from(document.querySelectorAll('[data-meeting-id]')).find((x) => !existing.includes(x.dataset.meetingId) && x.textContent.includes(filename))?.dataset.meetingId, { existing: [...existing], filename }, { timeout: 120000 });
    meetingId = await fresh.jsonValue();
    const meeting = workspace.locator('[data-meeting-id="' + meetingId + '"]');
    await meeting.waitFor({ state: 'visible', timeout: 120000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await openMeeting();
    await page.locator('[data-meeting-workspace]').waitFor({ state: 'visible', timeout: 30000 });
    const persisted = workspace.locator('[data-meeting-id="' + meetingId + '"]');
    await persisted.waitFor({ state: 'visible', timeout: 30000 });
    await persisted.click();
    evidence.push('golden fixture import persisted across leave/reload');
    }

    {
    const waitForTerminal = async (label) => {
      const deadline = Date.now() + 600000;
      let last = '';
      let row = null;
      while (Date.now() < deadline) {
        row = await rpc('get', { id: meetingId });
        const st = row?.status;
        if (st && st !== last) {
          timeline.push({ phase: label, at: new Date().toISOString(), status: st, version: row?.version ?? null, ...(row?.processingProgress ? { progress: row.processingProgress } : {}), ...(row?.error ? { error: row.error } : {}) });
          console.log('[runc2] ' + label + ' -> ' + st + (row?.error ? ' :: ' + row.error : ''));
          last = st;
        }
        if (st === 'ready' || st === 'failed') return row;
        await page.waitForTimeout(2500);
      }
      throw new Error('Timeout waiting for terminal meeting status; last=' + last);
    };
    let row = await waitForTerminal('attempt-1');
    let attemptNo = 1;
    while (row?.status === 'failed' && attemptNo <= 2) {
      attempts.push({ attempt: attemptNo, error: row?.error ?? null });
      attemptNo += 1;
      await rpc('retry', { id: meetingId });
      row = await waitForTerminal('attempt-' + attemptNo);
    }
    if (row?.status !== 'ready') {
      attempts.push({ attempt: attemptNo, error: row?.error ?? null });
      writeFileSync('mvp-evidence/e2e-run-c2-mode-b-result.json', JSON.stringify({ result: 'failed', meetingId, attempts, timeline }, null, 2));
      throw new Error('Summary pipeline did not reach ready: ' + JSON.stringify(attempts));
    }
    evidence.push('real glm-5.3-flash minutes for golden fixture reached ready (attempts=' + attemptNo + ')');
    const full = await rpc('get', { id: meetingId });
    writeFileSync('mvp-evidence/e2e-run-c2-meeting.json', JSON.stringify(full, null, 2));
    writeFileSync('mvp-evidence/e2e-run-c2-artifact.json', JSON.stringify(full?.artifact ?? {}, null, 2));
    console.log('[runc2] decisions=' + (full?.artifact?.decisions ?? []).length + ' action_items=' + (full?.artifact?.action_items ?? []).length);
    }

    await workspace.getByRole('tab', { name: '会议纪要', exact: true }).click();
    const minutes = workspace.locator('.mw-minutes');
    // Wrapper deviation (defect D3): the repo script's chained locator
    // minutes.locator('.mw-minutes > section') can never match in Playwright —
    // a chained query cannot anchor the `>` combinator on the scoped root
    // element itself (verified: chainSections=0 vs single-scope=4). Use the
    // renderer's stable section classes (client.js mw-sec-decisions/mw-sec-actions).
    const decisionSection = minutes.locator('section.mw-sec-decisions');
    const actionSection = minutes.locator('section.mw-sec-actions');
    const review = decisionSection.locator('ul > li > label > input[type="checkbox"][aria-label^="审核："]:enabled:not(:checked)').first();
    const reviewLabel = await review.getAttribute('aria-label', { timeout: 45000 });
    const approvedStatement = reviewLabel?.replace(/^审核：/, '').trim();
    if (!approvedStatement) throw new Error('No eligible decision checkbox is available.');
    const actions = actionSection.locator('ul > li > label > input[type="checkbox"][aria-label^="审核："]:enabled:not(:checked)');
    let excludedStatement = '';
    for (let i = 0; i < await actions.count(); i++) { const c = actions.nth(i); const label = (await c.getAttribute('aria-label', { timeout: 10000 }))?.replace(/^审核：/, '').trim() ?? ''; if (label && label !== approvedStatement && !approvedStatement.includes(label) && !label.includes(approvedStatement)) { excludedStatement = label; break; } }
    if (!excludedStatement) throw new Error('No distinct unchecked action item is available.');
    await review.check();
    // Wrapper deviation (defect D3b): the repo script's
    // review.waitFor({state:'checked'}) / state:'unchecked' use waitFor states
    // locator.waitFor does not support (attached|detached|visible|hidden only) —
    // assert checked state via waitForFunction instead.
    await page.waitForFunction(() => { const el = document.querySelector('section.mw-sec-decisions input[aria-label^="审核："]'); return el && el.checked; }, null, { timeout: 15000 });
    await page.waitForFunction((name) => { const items = [...document.querySelectorAll('section.mw-sec-actions input[aria-label]')]; const el = items.find((i) => i.getAttribute('aria-label') === '审核：' + name); return el && !el.checked; }, excludedStatement, { timeout: 15000 });
    await page.getByText('已保存审核结果。', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByText(/已审核\s*1\s*\//).waitFor({ state: 'visible', timeout: 15000 });
    const details = workspace.getByRole('region', { name: '会议详情' });
    const handoff = details.getByRole('button', { name: '继续对话', exact: true });
    await handoff.waitFor({ state: 'visible' });
    await handoff.click();
    const conversation = page.locator('[data-conversation-content][data-conversation-session]').filter({ visible: true }).last();
    await conversation.waitFor({ state: 'visible', timeout: 15000 });
    const composer = conversation.locator('[data-composer-seat] [data-composer-input][role="textbox"][contenteditable="true"]');
    await composer.waitFor({ state: 'visible' });
    const draft = await composer.innerText();
    if (!draft.includes(approvedStatement)) throw new Error('Approved statement missing from native composer draft.');
    if (draft.includes(excludedStatement)) throw new Error('Unchecked action item was included in composer draft.');
    if (await conversation.locator('[data-chat-flow-kind="user"]').count()) throw new Error('Handoff sent a user message; expected composer-only draft.');
    evidence.push('native host composer contains approved item only; no user chat flow');
    if (await workspace.getByRole('button', { name: /复制对话草稿/ }).count()) throw new Error('Clipboard fallback shown instead of native conversation.');
    await page.screenshot({ path: 'mvp-evidence/e2e-run-c2-handoff.png' });
    const result = { result: 'passed', mode: 'B', meetingId, modelRoute: { provider: saved?.settings?.summaryProvider, model: saved?.settings?.summaryModel }, attempts, timeline, evidence };
    writeFileSync('mvp-evidence/e2e-run-c2-mode-b-result.json', JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ result: 'passed', mode: 'B', meetingId, evidence }, null, 2));
  }
} catch (err) {
  await page.screenshot({ path: mode === 'A' ? 'mvp-evidence/e2e-run-c2-a-failure.png' : 'mvp-evidence/e2e-run-c2-b-failure.png' }).catch(() => {});
  console.error(String(err.message).replace(/https?:\/\/[^\s)]+/g, '[URL]'));
  process.exitCode = 1;
} finally {
  await browser.close();
}
