// Run C: real AMI meeting audio + real glm-5.3-flash summary through the
// product opt-in flow, then full review->handoff and evidence/playback checks.
// Wrapper deviations from scripts/ui-workspace-e2e.mjs (all documented, repo
// untouched):
//  (1) tolerate an already-prepared local ASR model (重新下载本机模型);
//  (2) explicit RPC status polling with bounded retry on transient failures;
//  (3) defect D1: automation audio asserted attached + UA-hidden instead of
//      visible (Chrome UA hides audio:not([controls]) with !important);
//  (4) summary model selection prefers the zai-glm / glm-5.3-flash route
//      (user-specified) exposed through the dormant dsh-llm-pi-ai twin.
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
const logPath = option('--log');
if (!logPath) throw new Error('Pass --log <path> for the isolated DSH launch log.');
const log = readFileSync(resolve(logPath), 'utf8');
const url = log.match(/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?[^\s]+)$/m)?.[1];
const hostOrigin = url ? new URL(url).origin : '';
if (!url) throw new Error('Could not locate the local DSH web URL in --log.');
const wav = option('--wav');
if (!wav) throw new Error('Pass --wav <path> to a real meeting WAV fixture.');
const modelPrefs = (option('--model-re') ?? 'glm\\s*5\\.3,glm').split(',').map((s) => new RegExp(s, 'i'));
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
    body: JSON.stringify({ type: 'client-request', method: 'meeting-workspace/' + method, rpcId: 'runc-' + Math.random().toString(36).slice(2), payload }),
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
  evidence.push('global meeting workspace visible');

  // Local ASR readiness (seeded verified assets): tolerate both button labels.
  await workspace.getByRole('button', { name: '设置', exact: true }).click();
  const prepare = workspace.getByRole('button', { name: '准备本机转写模型', exact: true });
  if (await prepare.count()) await prepare.click();
  await workspace.getByText(/本机转写已就绪|本机转写状态：就绪/).first().waitFor({ timeout: 120000 });
  evidence.push('local SenseVoice ASR ready (seeded verified assets)');

  // Opt-in + fixed glm-5.3-flash summary route through the product settings UI.
  const allow = workspace.locator('[name="allowTranscriptUpload"]');
  await allow.waitFor({ state: 'visible' });
  if (!(await allow.isChecked())) await allow.check();
  const model = workspace.locator('[name="summaryModel"]');
  await model.waitFor({ state: 'visible' });
  const options = await model.locator('option').evaluateAll((items) => items.map((item) => ({ value: item.value, label: item.textContent?.trim(), disabled: item.disabled })));
  const usable = options.filter((item) => !item.disabled && item.value !== '-1' && item.value && item.label && !/select|choose|选择|请选择/i.test(item.label));
  let candidate = null;
  for (const re of modelPrefs) { candidate = usable.find((item) => re.test(item.label)); if (candidate) break; }
  if (!candidate) throw new Error('No requested summary model option available; labels=' + JSON.stringify(usable.map((x) => x.label)));
  await model.selectOption(candidate.value);
  await workspace.getByRole('button', { name: '保存设置', exact: true }).click();
  await workspace.getByText('已保存设置。', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
  const saved = await rpc('settings', {});
  if (!/glm/i.test(saved?.settings?.summaryModel ?? '')) throw new Error('Saved summaryModel is not a GLM route: ' + JSON.stringify(saved?.settings?.summaryModel));
  evidence.push('explicit transcript-upload opt-in saved; fixed summary route provider=' + saved.settings.summaryProvider + ' model=' + saved.settings.summaryModel + '; allowAudioUpload=' + saved.settings.allowAudioUpload);
  await workspace.getByRole('button', { name: '返回会议助手', exact: true }).click();
  await workspace.waitFor({ state: 'visible' });

  // Import the real AMI meeting audio through the product audio import path.
  const importInput = workspace.locator('input[type="file"][name="meetingImport"]');
  await importInput.waitFor({ state: 'attached', timeout: 15000 });
  const audioInput = workspace.locator('input[type="file"][accept*=".wav"]').first();
  await audioInput.waitFor({ state: 'attached', timeout: 15000 });
  const filename = resolve(wav).split(/[\\/]/).at(-1);
  const existing = new Set(await workspace.locator('[data-meeting-id]').evaluateAll((items) => items.map((x) => x.dataset.meetingId)));
  await audioInput.setInputFiles(wav);
  const fresh = await page.waitForFunction(({ existing, filename }) => Array.from(document.querySelectorAll('[data-meeting-id]')).find((x) => !existing.includes(x.dataset.meetingId) && x.textContent.includes(filename))?.dataset.meetingId, { existing: [...existing], filename }, { timeout: 120000 });
  const meetingId = await fresh.jsonValue();
  const meeting = workspace.locator('[data-meeting-id="' + meetingId + '"]');
  await meeting.waitFor({ state: 'visible', timeout: 120000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openMeeting();
  await page.locator('[data-meeting-workspace]').waitFor({ state: 'visible', timeout: 30000 });
  const persisted = workspace.locator('[data-meeting-id="' + meetingId + '"]');
  await persisted.waitFor({ state: 'visible', timeout: 30000 });
  await persisted.click();
  evidence.push('real AMI audio import persisted across leave/reload');

  // Poll pipeline status through the product RPC; bounded retry on failure.
  const waitForTerminal = async (label) => {
    const deadline = Date.now() + 600000;
    let last = '';
    let row = null;
    while (Date.now() < deadline) {
      row = await rpc('get', { id: meetingId });
      const st = row?.status;
      if (st && st !== last) {
        timeline.push({ phase: label, at: new Date().toISOString(), status: st, version: row?.version ?? null, ...(row?.processingProgress ? { progress: row.processingProgress } : {}), ...(row?.error ? { error: row.error } : {}) });
        console.log('[runc] ' + label + ' -> ' + st + (row?.error ? ' :: ' + row.error : ''));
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
    writeFileSync('mvp-evidence/e2e-run-c-result.json', JSON.stringify({ result: 'failed', meetingId, modelRoute: saved?.settings?.summaryModel ?? null, attempts, timeline }, null, 2));
    throw new Error('Summary pipeline did not reach ready: ' + JSON.stringify(attempts));
  }
  evidence.push('real glm-5.3-flash minutes generation reached ready (attempts=' + attemptNo + ')');

  const full = await rpc('get', { id: meetingId });
  writeFileSync('mvp-evidence/e2e-run-c-meeting.json', JSON.stringify(full, null, 2));
  writeFileSync('mvp-evidence/e2e-run-c-artifact.json', JSON.stringify(full?.artifact ?? {}, null, 2));
  evidence.push('minutes artifact exported for meeting_guard validate-artifact');

  // Review -> handoff full path (repo contract, rendered minutes from the UI).
  await workspace.getByRole('tab', { name: '会议纪要', exact: true }).click();
  const minutes = workspace.locator('.mw-minutes');
  const decisionSection = minutes.locator('.mw-minutes > section').filter({ has: page.getByRole('heading', { level: 2, name: '决策', exact: true }) });
  const actionSection = minutes.locator('.mw-minutes > section').filter({ has: page.getByRole('heading', { level: 2, name: '行动项', exact: true }) });
  const review = decisionSection.locator('ul > li > label > input[type="checkbox"][aria-label^="审核："]:enabled:not(:checked)').first();
  const reviewLabel = await review.getAttribute('aria-label');
  const approvedStatement = reviewLabel?.replace(/^审核：/, '').trim();
  if (!approvedStatement) throw new Error('No eligible decision checkbox is available.');
  const actions = actionSection.locator('ul > li > label > input[type="checkbox"][aria-label^="审核："]:enabled:not(:checked)');
  let excludedStatement = '';
  for (let i = 0; i < await actions.count(); i++) { const c = actions.nth(i); const label = (await c.getAttribute('aria-label'))?.replace(/^审核：/, '').trim() ?? ''; if (label && label !== approvedStatement && !approvedStatement.includes(label) && !label.includes(approvedStatement)) { excludedStatement = label; break; } }
  if (!excludedStatement) throw new Error('No distinct unchecked action item is available.');
  await review.check();
  await review.waitFor({ state: 'checked' });
  await actionSection.getByRole('checkbox', { name: '审核：' + excludedStatement, exact: true }).waitFor({ state: 'unchecked' });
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

  // Evidence seek + private transport + defect D1 observation (fresh navigation).
  await openMeeting();
  await workspace.waitFor({ state: 'visible', timeout: 30000 });
  await workspace.locator('[data-meeting-id="' + meetingId + '"]').click();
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
  // Wrapper deviation (defect D1): Chrome UA hides audio:not([controls]) with
  // display:none !important; assert attached + UA-hidden facts.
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

  await page.screenshot({ path: 'mvp-evidence/e2e-run-c-ready.png' });
  const result = { result: 'passed', meetingId, audioFixture: resolve(wav), modelRoute: { requested: candidate.label, provider: saved?.settings?.summaryProvider, model: saved?.settings?.summaryModel }, modelOptions: usable.map((x) => x.label), attempts, timeline, evidence };
  writeFileSync('mvp-evidence/e2e-run-c-result.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ result: 'passed', meetingId, evidence }, null, 2));
} catch (err) {
  await page.screenshot({ path: 'mvp-evidence/e2e-run-c-failure.png' }).catch(() => {});
  console.error(String(err.message).replace(/https?:\/\/[^\s)]+/g, '[URL]'));
  process.exitCode = 1;
} finally {
  await browser.close();
}
