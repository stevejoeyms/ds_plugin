import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Windows checkout usually has no local node_modules; fall back to the globally installed
// Playwright CLI bundle exactly like scripts/ui-workspace-live-record.mjs does.
async function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try { return require('playwright-core'); } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' || !process.env.APPDATA) throw error;
  }
  return import(pathToFileURL(join(process.env.APPDATA, 'npm', 'node_modules', '@playwright', 'cli',
    'node_modules', 'playwright-core', 'index.mjs')).href);
}

// Isolated real DSH host run. Never print the bootstrap log or any credential-bearing
// lines; only extract the local web URL and redact it from diagnostic output.
const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const logPath = option('--log');
if (!logPath) throw new Error('Pass --log <path> for the existing isolated DSH launch log.');
const log = readFileSync(resolve(logPath), 'utf8');
const url = log.match(/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?[^\s]+)$/m)?.[1];
const hostOrigin = url ? new URL(url).origin : '';
if (!url) throw new Error('Could not locate the local DSH web URL in --log.');
const transcript = resolve(option('--text') ?? 'tests/golden/requirements_review_transcript.txt');
const wav = option('--wav');
const textOnlyNoProvider = args.includes('--text-only-no-provider');
const externalAsrMock = args.includes('--external-asr-mock');
const approvedStatement = 'BI Dashboard 二期保留现有指标口径，不改动历史数据计算逻辑。';
const optIn = args.includes('--setup-opt-in');
mkdirSync('mvp-evidence', {recursive:true});
const { chromium } = await loadPlaywright();
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext();
const page = await context.newPage();
const evidence = [];
try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  // Isolated bootstrap may initially show the normal DSH startup gate.
  const continueGate = page.getByRole('button', { name: 'Continue', exact: true });
  await continueGate.waitFor({state:'visible',timeout:12000}).then(()=>continueGate.click()).catch(()=>{});
  await page.waitForLoadState('domcontentloaded').catch(() => {});

  const workspaceSelector = '[data-meeting-workspace]';
  const entry = page.getByRole('button', { name: '会议助手', exact: true }).first();
  const openMeeting = async () => {
    await entry.waitFor({state:'visible',timeout:30000});
    const starter=page.getByRole('dialog').filter({hasText:'Get started'});
    await starter.waitFor({state:'visible',timeout:5000}).then(()=>starter.getByRole('button',{name:/close/i}).click()).catch(()=>{});
    if (!(await page.locator(workspaceSelector).isVisible())) await entry.click();
  };
  await openMeeting();
  const workspace = page.locator('[data-meeting-workspace]');
  await workspace.waitFor({ state: 'visible', timeout: 15000 });
  evidence.push('global meeting workspace visible');
  if (await page.getByText('Open right sidebar', { exact: true }).count()) throw new Error('Unexpected right dock entry in meeting workspace.');

  if (wav) {
    await page.getByRole('button',{name:'设置',exact:true}).click();
    await page.getByText(/本机转写状态：/).first().waitFor({state:'visible',timeout:15000});
    if (!await page.getByText(/本机转写已就绪|本机转写状态：就绪/).first().isVisible().catch(() => false)) {
      if (!await page.getByRole('button',{name:/^(正在下载本机模型…|正在准备本机模型…)$/}).isVisible().catch(() => false)) {
        const prepare=page.getByRole('button',{name:/^(准备本机转写模型|下载本机转写模型（~230 MB）|重试下载本机模型|重试准备本机模型)$/});
        await prepare.click();
      }
      await page.getByText(/本机转写已就绪|本机转写状态：就绪/).first().waitFor({timeout:120000});
    }
    await page.getByRole('button',{name:'返回会议助手',exact:true}).click();
  }
  if (optIn) {
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const allow = page.locator('[name="allowTranscriptUpload"]');
    await allow.waitFor({ state: 'visible' });
    if (!(await allow.isChecked())) await allow.check();
    const model = page.locator('[name="summaryModel"]');
    if (await model.count()) {
      const options = await model.locator('option').evaluateAll((items) => items.map((item) => ({ value: item.value, label: item.textContent?.trim(), disabled: item.disabled })));
      const candidate = options.find((item) => !item.disabled && item.value !== '-1' && item.value && item.label && !/select|choose|选择|请选择/i.test(item.label));
      if (!candidate) throw new Error('No non-placeholder summary model option is available.');
      await model.selectOption(candidate.value);
    }
    const save = page.getByRole('button', { name: '保存设置', exact: true });
    await save.click();
    await page.getByRole('button', { name: '返回会议助手', exact: true }).click();
    await workspace.waitFor({ state: 'visible' });
    evidence.push('explicit transcript-upload opt-in saved through settings');
  }

  const importInput = workspace.locator('input[type="file"][name="meetingImport"]');
  await importInput.waitFor({ state: 'attached', timeout: 15000 });
  const filename = (wav || transcript).split(/[\\/]/).at(-1);
  const existing = new Set(await workspace.locator('[data-meeting-id]').evaluateAll(items=>items.map(x=>x.dataset.meetingId)));
  if (!wav) await importInput.setInputFiles(transcript);
  // Audio is a distinct optional capture/import path, supplied explicitly by the runner.
  if (wav) {
    const audioInput = workspace.locator('input[type="file"][accept*=".wav"]').first();
    await audioInput.waitFor({ state: 'attached', timeout: 15000 });
    await audioInput.setInputFiles(wav);
  }
  const fresh = await page.waitForFunction(({existing,filename})=>Array.from(document.querySelectorAll('[data-meeting-id]')).find(x=>!existing.includes(x.dataset.meetingId)&&x.textContent.includes(filename))?.dataset.meetingId,{existing:[...existing],filename},{timeout:120000});
  const meetingId=await fresh.jsonValue();
  const meeting=workspace.locator('[data-meeting-id="'+meetingId+'"]');
  await meeting.waitFor({state:'visible',timeout:120000});
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openMeeting();
  await page.locator('[data-meeting-workspace]').waitFor({ state: 'visible', timeout: 30000 });
  const persisted = workspace.locator('[data-meeting-id="'+meetingId+'"]');
  await persisted.waitFor({ state: 'visible', timeout: 30000 });
  await persisted.click();
  evidence.push('import persisted across leave/reload');

  if (externalAsrMock) {
    const prevSettings = await page.evaluate(async () => {
      const r = await fetch('/api/meeting-workspace/settings', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', method: 'meeting-workspace/settings', rpcId: 'e2e-prev', payload: {} }),
      });
      return (await r.json())?.result?.value?.settings;
    });
    const mockSrv = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '' } }] }));
    });
    await new Promise((r) => mockSrv.listen(0, '127.0.0.1', r));
    const mockPort = mockSrv.address().port;
    try {
      await workspace.getByRole('button', { name: '设置', exact: true }).click();
      const settingsPanel = workspace.getByRole('region', { name: '会议助手设置' });
      await settingsPanel.locator('select[name="asrProvider"]').selectOption('external-api');
      await settingsPanel.getByPlaceholder('https://api.openai.com/v1').fill(`http://127.0.0.1:${mockPort}/compatible-mode/v1`);
      await settingsPanel.getByPlaceholder('sk-...').fill('sk-e2e-mock-12345678');
      await settingsPanel.getByPlaceholder('whisper-1 / qwen3-asr-flash').fill('qwen3-asr-flash');
      await settingsPanel.getByRole('button', { name: '测试连接', exact: true }).click();
      await settingsPanel.getByText(/连接成功（协议：openai-chat-audio/).waitFor({ state: 'visible', timeout: 10000 });
      await settingsPanel.getByRole('button', { name: '保存设置', exact: true }).click();
      await settingsPanel.getByText('已保存设置。', { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
      evidence.push('Settings external-api probe (openai-chat-audio) and save verified');
    } finally {
      mockSrv.close();
      if (prevSettings) {
        await page.evaluate(async (restore) => {
          await fetch('/api/meeting-workspace/settings', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ type: 'client-request', method: 'meeting-workspace/settings', rpcId: 'e2e-restore', payload: { settings: restore } }),
          });
        }, prevSettings).catch(() => {});
      }
    }
    console.log(JSON.stringify({ result: 'passed', evidence }, null, 2));
  } else if (textOnlyNoProvider) {
    await page.getByText(/未在设置允许向固定模型发送转写/).first().waitFor({state:'visible',timeout:Number(option('--processing-timeout-ms')||120000)});
    if(wav) {
      await workspace.getByRole('button',{name:'分栏对照',exact:true}).click();
      await workspace.getByRole('tab',{name:'会议纪要',exact:true}).click();
      const summaryEvidence=workspace.locator('.mw-minutes li').filter({has:workspace.locator('button[title="查看证据"]')});
      let summarySeek=null;
      for(let i=0;i<await summaryEvidence.count();i++){const row=summaryEvidence.nth(i);const button=row.locator('button[title="查看证据"]');const stamp=(await button.innerText()).trim();if(/^00:10(?:\s*[-–—]|$)/.test(stamp)){summarySeek=button;break;}}
      let summaryEvidenceOpened=false;
      if(summarySeek){await summarySeek.click();summaryEvidenceOpened=true;}
      else{await workspace.getByRole('tab',{name:'转写原文',exact:true}).click();const seek=workspace.locator('button[title="定位到 00:10"]');await seek.waitFor({state:'visible',timeout:15000});await seek.click();}
      let audioScope=workspace.locator('.mw-playback');
      const split=workspace.locator('aside[aria-label="分栏对照"]');
      if(summaryEvidenceOpened){await split.waitFor({state:'visible',timeout:15000});audioScope=split.locator('.mw-playback');}
      const highlight=audioScope.locator('.mw-highlight');
      await highlight.waitFor({state:'visible',timeout:15000});
      if(!(await highlight.innerText()).includes('00:10'))throw new Error('00:10 transcript evidence was not highlighted.');
      const player=audioScope.locator('audio[aria-label="播放原声"]');
      await player.waitFor({state:'visible'});
      const route=await player.evaluate(async a=>{const full=await fetch(a.currentSrc);const ranged=await fetch(a.currentSrc,{headers:{Range:'bytes=0-63'}});return {origin:new URL(a.currentSrc).origin,path:new URL(a.currentSrc).pathname,full:full.status,type:full.headers.get('content-type'),cache:full.headers.get('cache-control'),acceptRanges:full.headers.get('accept-ranges'),range:ranged.status,contentRange:ranged.headers.get('content-range')}});
      if(route.origin!==hostOrigin||!route.path.endsWith('/api/meeting-workspace/media')||route.full!==200||route.type!=='audio/wav'||!route.cache?.includes('private')||!route.cache?.includes('no-store')||route.acceptRanges!=='bytes'||route.range!==206||!route.contentRange)throw Error('Private audio transport: '+JSON.stringify(route));
      await page.waitForFunction(()=>{const a=document.querySelector('[data-meeting-workspace] .mw-playback audio[aria-label="播放原声"]');return a&&a.readyState>=1&&!a.seeking&&Math.abs(a.currentTime-10)<0.25&&a.paused},null,{timeout:15000});
      await player.evaluate(async a=>{a.muted=true;await a.play()});
      await page.waitForFunction(()=>{const a=document.querySelector('[data-meeting-workspace] .mw-playback audio[aria-label="播放原声"]');return a&&!a.paused&&a.muted&&a.currentTime>10.1},null,{timeout:10000});
      await player.evaluate(a=>a.pause());
      evidence.push('00:10 evidence seek and muted original-audio playback verified via private same-origin WAV route');
    }
    if (args.includes('--long-load')) {
      const duration=await workspace.locator('.mw-playback audio').first().evaluate(a=>a.duration);
      if(Math.abs(duration-2700)>1)throw Error('Expected 45-minute audio: '+duration);
      const stamps=await workspace.locator('.mw-playback .mw-stamp').allTextContents();
      if(!stamps.some(s=>/^44:[3-5][0-9]$/.test(s.trim())))throw Error('No ASR anchors near end of 45-minute source');
      evidence.push('45-minute synthetic local ASR; late-file anchors and duration verified');
    }
    await page.screenshot({path:args.includes('--long-load')?'mvp-evidence/workspace-long-load.png':wav?'mvp-evidence/workspace-local-audio.png':'mvp-evidence/workspace-private.png'});
    console.log(JSON.stringify({result:'passed',evidence:[...evidence,'transcript retained without sending to model']}));
  } else {
  // Use the actual first eligible decision and a distinct actionable item from the rendered minutes.
  await workspace.getByRole('tab', { name: '会议纪要', exact: true }).click();
  // Bounded wait for the summary pipeline to reach a terminal state: providers differ
  // widely in latency, and a hard failure renders .mw-error-card in the detail pane.
  const rawSummaryTimeout = option('--summary-timeout-ms');
  const summaryTimeout = rawSummaryTimeout === undefined ? 300000 : Number(rawSummaryTimeout);
  if (!Number.isFinite(summaryTimeout) || summaryTimeout <= 0) {
    throw new Error('Invalid --summary-timeout-ms value: ' + rawSummaryTimeout);
  }
  await page.waitForFunction(() => {
    const detail = document.querySelector('[data-meeting-workspace] [aria-label="会议详情"]');
    if (!detail) return false;
    return !!detail.querySelector('.mw-minutes > section') || !!detail.querySelector('.mw-error-card');
  }, null, { timeout: summaryTimeout });
  const errorCard = workspace.getByRole('region', { name: '会议详情' }).locator('.mw-error-card').first();
  if (await errorCard.isVisible().catch(() => false)) {
    const failText = ((await errorCard.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
    throw new Error('Summary pipeline failed before minutes rendered: ' + failText.slice(0, 200));
  }
  const decisionSection=workspace.locator('.mw-minutes > section').filter({has:page.getByRole('heading',{level:2,name:'决策',exact:true})});
  const actionSection=workspace.locator('.mw-minutes > section').filter({has:page.getByRole('heading',{level:2,name:'行动项',exact:true})});
  const review=decisionSection.locator('ul > li > label > input[type="checkbox"][aria-label^="审核："]:enabled:not(:checked)').first();
  const reviewLabel=await review.getAttribute('aria-label');
  const approvedStatement=reviewLabel?.replace(/^审核：/,'').trim();
  if(!approvedStatement)throw new Error('No eligible decision checkbox is available.');
  const actions=actionSection.locator('ul > li > label > input[type="checkbox"][aria-label^="审核："]:enabled:not(:checked)');
  let excludedStatement='';
  for(let i=0;i<await actions.count();i++){const candidate=actions.nth(i);const label=(await candidate.getAttribute('aria-label'))?.replace(/^审核：/,'').trim()??'';if(label&&label!==approvedStatement&&!approvedStatement.includes(label)&&!label.includes(approvedStatement)){excludedStatement=label;break;}}
  if(!excludedStatement)throw new Error('No distinct unchecked action item is available.');
  const waitChecked = async (locator, expected) => {
    await locator.waitFor({ state: 'attached', timeout: 15000 });
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if ((await locator.isChecked()) === expected) return;
      await page.waitForTimeout(100);
    }
    throw new Error(`Expected checkbox checked=${expected}`);
  };
  await review.check();
  await waitChecked(decisionSection.getByRole('checkbox',{name:reviewLabel,exact:true}).first(), true);
  await actions.evaluateAll((items)=>{for(const item of items){const phrase=item.getAttribute('aria-label')?.replace(/^审核：/,'').trim();if(phrase&&phrase!==item.closest('li')?.querySelector('input:checked')?.getAttribute('aria-label')?.replace(/^审核：/,'').trim())break;}});
  await waitChecked(actionSection.getByRole('checkbox',{name:'审核：'+excludedStatement,exact:true}).first(), false);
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

  console.log(JSON.stringify({ result: 'passed', evidence, textFixture: transcript, audioFixture: wav ?? null, setupOptIn: optIn }, null, 2));
  }
} catch (err) {
  await page.screenshot({path:'mvp-evidence/workspace-test-failure.png'}).catch(()=>{});
  console.error(String(err.message).replace(/https?:\/\/[^\s)]+/g,'[URL]'));
  process.exitCode=1;
} finally {
  await browser.close();
}
