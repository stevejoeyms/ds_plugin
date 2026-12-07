// Optional hardware test; never run in CI. The operator must first obtain explicit
// authorization for real Windows microphone and system playback capture from the user.
// node scripts/ui-workspace-live-record.mjs --log <isolated-host.log> --confirm-authorized-live-audio
// Do not use the production host log. If UI cleanup cannot be confirmed, shut down
// the isolated host immediately; closing the browser alone does not stop capture.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const confirmation = 'confirm-authorized-live-audio';
const frequency = 997;
const maxWavBytes = 32 * 1024 * 1024;
const usage = 'Usage: node scripts/ui-workspace-live-record.mjs --log <isolated-host.log> --confirm-authorized-live-audio [--headless] [--sustain-seconds 0..60]';

async function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try { return require('playwright-core'); } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' || !process.env.APPDATA) throw error;
  }
  return import(pathToFileURL(join(process.env.APPDATA, 'npm', 'node_modules', '@playwright', 'cli',
    'node_modules', 'playwright-core', 'index.mjs')).href);
}

function wavData(bytes) {
  const ascii = (offset) => bytes.toString('ascii', offset, offset + 4);
  assert.ok(bytes.length >= 44 && ascii(0) === 'RIFF' && ascii(8) === 'WAVE', 'Invalid WAV header');
  assert.equal(bytes.readUInt32LE(4) + 8, bytes.length, 'Incomplete WAV');
  let fmt, data;
  for (let i = 12; i + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(i + 4);
    assert.ok(i + 8 + size <= bytes.length, 'Truncated WAV chunk');
    if (ascii(i) === 'fmt ') fmt = bytes.subarray(i + 8, i + 8 + size);
    if (ascii(i) === 'data') data = bytes.subarray(i + 8, i + 8 + size);
    i += 8 + size + size % 2;
  }
  assert.ok(fmt?.length >= 16 && data?.length, 'WAV format or sample data missing');
  let format = fmt.readUInt16LE(0);
  if (format === 0xfffe && fmt.length >= 40) format = fmt.readUInt32LE(24);
  const channels = fmt.readUInt16LE(2), sampleRate = fmt.readUInt32LE(4);
  const align = fmt.readUInt16LE(12), bits = fmt.readUInt16LE(14);
  assert.ok(channels && sampleRate && align && align === channels * bits / 8 && data.length % align === 0,
    'Invalid WAV sample layout');
  assert.ok((format === 1 && [8, 16, 24, 32].includes(bits)) || (format === 3 && [32, 64].includes(bits)),
    'Unsupported WAV encoding for signal analysis');
  const frames = data.length / align;
  function sample(frame, channel) {
    const offset = frame * align + channel * bits / 8;
    if (format === 3) return bits === 32 ? data.readFloatLE(offset) : data.readDoubleLE(offset);
    if (bits === 8) return (data[offset] - 128) / 128;
    return data.readIntLE(offset, bits / 8) / (2 ** (bits - 1));
  }
  return { channels, sampleRate, bits, frames, durationMs: 1000 * frames / sampleRate, sample };
}

function micBaseline(wav) {
  // Only the first 0.8 seconds (before pause and before the test tone). A nonzero
  // independently recorded signal is evidence, not a claim of intelligible speech.
  const end = Math.min(wav.frames, Math.floor(wav.sampleRate * 0.8));
  let rms = 0;
  for (let ch = 0; ch < wav.channels; ch++) {
    let sum = 0, square = 0;
    for (let i = 0; i < end; i++) {
      const n = wav.sample(i, ch);
      assert.ok(Number.isFinite(n), 'Invalid microphone sample');
      sum += n; square += n * n;
    }
    rms = Math.max(rms, Math.sqrt(Math.max(0, square / end - (sum / end) ** 2)));
  }
  return rms;
}

function detectTone(wav) {
  const step = Math.floor(wav.sampleRate / 10);
  let amplitude = 0, matchedWindows = 0;
  for (let start = 0; start + step <= wav.frames; start += step) {
    let detected = false;
    for (let ch = 0; ch < wav.channels; ch++) {
      let sin = 0, cos = 0, sum = 0, square = 0;
      for (let i = 0; i < step; i++) {
        const n = wav.sample(start + i, ch), phase = 2 * Math.PI * frequency * i / wav.sampleRate;
        assert.ok(Number.isFinite(n), 'Invalid system sample');
        sin += n * Math.sin(phase); cos += n * Math.cos(phase); sum += n; square += n * n;
      }
      const peak = 2 * Math.hypot(sin, cos) / step;
      const variance = square / step - (sum / step) ** 2;
      if (peak >= 0.0001 && peak ** 2 / 2 >= variance * 0.35) {
        amplitude = Math.max(amplitude, peak);
        detected = true;
      }
    }
    if (detected) matchedWindows++;
  }
  return { frequencyHz: frequency, matchedWindows, amplitude };
}

async function run({ logPath, headless, sustainMs }) {
  assert.equal(process.platform, 'win32', 'This test requires Windows');
  const log = await readFile(resolve(logPath), 'utf8');
  const matches = [...log.matchAll(/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?[^\s]+)\r?$/gm)];
  assert.equal(matches.length, 1, 'Expected exactly one local DSH Web URL from the isolated log');
  const url = new URL(matches[0][1]);
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ channel: 'chrome', headless,
    ignoreDefaultArgs: ['--mute-audio'], args: ['--autoplay-policy=no-user-gesture-required'] });
  let page, attemptedStart = false, confirmedStop = false;
  const evidence = [];
  try {
    page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 20000 });
    const continueGate = page.getByRole('button', { name: 'Continue', exact: true });
    await continueGate.waitFor({ state: 'visible', timeout: 10000 }).then(() => continueGate.click()).catch(() => {});
    const entry = page.getByRole('button', { name: '会议助手', exact: true }).first();
    await entry.waitFor({ state: 'visible', timeout: 20000 });
    assert.equal(new URL(page.url()).origin, url.origin, 'Unexpected host origin');
    const starter = page.getByRole('dialog').filter({ hasText: 'Get started' });
    await starter.waitFor({state:'visible',timeout:5000}).then(()=>starter.getByRole('button',{name:/close/i}).click()).catch(()=>{});
    const workspace = page.locator('[data-meeting-workspace]');
    if (!(await workspace.isVisible())) await entry.click();
    await workspace.waitFor({ state: 'visible' });
    const button = (name) => workspace.locator('.mw-rail-head').getByRole('button', { name, exact: true });
    const recording = workspace.locator('.mw-recording[data-status="recording"]');
    const paused = workspace.locator('.mw-recording[data-status="paused"]');
    assert.equal(await button('结束录音').count(), 0, 'Host already has a live recording');
    // Use the browser context's cookies, without relying on renderer timers during navigation.
    async function rpc(method,payload,timeout=12000) {
      const rpcId=randomUUID();
      const endpoint=new URL('/api/meeting-workspace/'+method,url.origin);
      const response=await page.request.post(endpoint.href,{timeout,maxRedirects:0,
        data:{type:'client-request',method:'meeting-workspace/'+method,rpcId,payload}});
      try {
        assert.ok(response.ok(),method+' HTTP '+response.status());
        const reply=await response.json();
        assert.ok(reply.type==='server-response'&&reply.rpcId===rpcId&&reply.result?.ok,
          method+' failed: '+(reply.result?.error?.message??'invalid response'));
        return reply.result.value;
      } finally {await response.dispose();}
    }
    async function read(method,payload) {
      // The DSH bridge can reset a pooled connection right after a page navigation;
      // reads are side-effect free, so retry transport errors as well as timeouts.
      let lastErr;
      for (let attempt = 0; attempt < 3; attempt++) {
        try { return await rpc(method, payload); }
        catch (err) {
          lastErr = err;
          if (!/timed? ?out|timeout|ECONNRESET|ECONNABORTED|socket hang up/i.test(err.message) || attempt === 2) throw err;
          await delay(attempt === 0 ? 200 : 500);
        }
      }
      throw lastErr;
    }
    const ACTIVE_STATUSES = ['starting', 'recording', 'pausing', 'paused', 'resuming', 'stopping'];
    async function waitForServerState(targetId, predicate, timeoutMs, label) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const detail = await read('get', { id: targetId });
        if (predicate(detail)) return detail;
        if (detail.status === 'failed') {
          throw new Error('Recording failed during ' + label + ': ' + (detail.error || 'unknown error'));
        }
        await delay(300);
      }
      throw new Error('Record ' + label + ' was not confirmed by server state');
    }
    const { settings } = await read('settings', {});
    assert.ok(settings?.allowAudioUpload === false && settings.allowTranscriptUpload === false &&
      settings.asrProvider === 'sensevoice-local', 'Refusing capture: use an isolated host with local ASR and uploads disabled');
    const existing = await read('list', {});
    assert.ok(Array.isArray(existing) && !existing.some(x=>ACTIVE_STATUSES.includes(x.status)), 'Expected an isolated workspace with no active recording');

    async function clickRecord(action, label) {
      // Register the waiter before clicking: pause/resume dispatch their RPC on the first click,
      // and a fast ack can land before a late waitForResponse would start listening.
      let settleError;
      const settled = page.waitForResponse(r => {
        if (new URL(r.url()).origin !== url.origin ||
          !new URL(r.url()).pathname.endsWith('/api/meeting-workspace/record') ||
          r.request().method() !== 'POST') return false;
        try { return r.request().postDataJSON()?.payload?.action === action; }
        catch { return false; }
      }, { timeout: action === 'start' ? 40000 : 12000 }).catch((error) => { settleError = error; return null; });
      await button(label).click();
      let confirmBtn = null;
      if (action === 'start' || action === 'stop') {
        const dialog = page.locator('[data-meeting-recording-overlay] [role="dialog"]');
        await dialog.waitFor({ state: 'visible', timeout: 5000 });
        confirmBtn = dialog.getByRole('button', { name: action === 'start' ? '确定开始录音' : '结束录音', exact: true });
      }
      const response = await Promise.all([settled, confirmBtn ? confirmBtn.click() : Promise.resolve()]).then(([value]) => value);
      if (response) {
        assert.ok(response.ok(), 'UI recorder request failed for ' + action + ' (HTTP ' + response.status() + ')');
        const body = await response.json();
        assert.ok(body.result?.ok, 'UI recorder rejected ' + action + ': ' + (body.result?.error?.message ?? 'unknown error'));
        return body.result.value.id;
      }
      // A slow stop can lose its reply on this bridge (ECONNRESET after the sidecar exits).
      // The action itself still happened, so confirm by state instead of failing the run.
      assert.match(String(settleError?.message ?? ''), /Timeout|ECONNRESET|ECONNABORTED|socket hang up/i,
        'Unexpected record failure for ' + action + ': ' + (settleError?.message ?? 'no response'));
      evidence.push('record ' + action + ' reply lost; confirmed by state');
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        const list = await read('list', {});
        const active = list.find((item) => ACTIVE_STATUSES.includes(item.status));
        if (action === 'start' && active) return active.id;
        if (action === 'stop' && (!active || active.status === 'stopping')) return id;
        if (action === 'pause' && (active?.status === 'pausing' || active?.status === 'paused')) return active.id;
        if (action === 'resume' && (active?.status === 'resuming' || active?.status === 'recording')) return active.id;
        await delay(500);
      }
      throw new Error('Record ' + action + ' was not confirmed by state');
    }

    const stopIfVisible = async () => {
      if (!(await button('结束录音').isVisible())) return false;
      await clickRecord('stop', '结束录音');
      return true;
    };
    let id, frozen, resumed, toneError;
    try {
      attemptedStart = true;
      id = await clickRecord('start', '开始录音');
      assert.match(id, /^[a-f0-9-]{36}$/i);
      await recording.waitFor({ state: 'visible' });
      evidence.push('Start confirmation accepted; UI shows recording');
      const overlay=page.locator('[data-meeting-recording-overlay]');
      // The note pad also renders record controls, so orb actions must be scoped to the orb panel.
      const orbPanel=overlay.locator('.mw-orb-panel');
      await page.getByRole('button',{name:'Plugins',exact:true}).first().click();
      await workspace.waitFor({state:'hidden'});
      await overlay.locator('button[aria-expanded]').click();
      await orbPanel.getByRole('button',{name:'结束录音',exact:true}).waitFor({state:'visible'});
      assert.equal((await read('get',{id})).status,'recording');
      await orbPanel.getByRole('button',{name:'打开会议',exact:true}).click();
      await workspace.waitFor({state:'visible'});
      evidence.push('Recording continued on another DSH page; global orb controls remained available');
      await delay(1200); // Quiet baseline for independent microphone signal evidence.
      assert.equal(await clickRecord('pause', '暂停录音'), id);
      await waitForServerState(id, d => d.status === 'paused', 20000, 'pause');
      await paused.waitFor({ state: 'visible', timeout: 15000 });
      frozen = (await read('get', { id })).recordingElapsedMs;
      await delay(1300);
      const still = (await read('get', { id })).recordingElapsedMs;
      assert.ok(frozen > 0 && Math.abs(still - frozen) < 50, 'Recording time advanced while paused');
      evidence.push('Pause UI visible; authenticated elapsed time stayed fixed');
      assert.equal(await clickRecord('resume', '继续录音'), id);
      await waitForServerState(id, d => d.status === 'recording', 20000, 'resume');
      await recording.waitFor({ state: 'visible', timeout: 15000 });
      // This Web Audio oscillator is only a local playback source, never a mic source.
      try {
        await page.evaluate(async (hz) => {
          const context = new AudioContext();
          try {
            await Promise.race([context.resume(), new Promise((_, reject) => setTimeout(() => reject(new Error('Audio output did not start')), 1500))]);
            const oscillator = context.createOscillator(), gain = context.createGain();
            const start = context.currentTime + 0.03;
            oscillator.frequency.value = hz;
            gain.gain.setValueAtTime(0, start);
            gain.gain.linearRampToValueAtTime(0.08, start + 0.03);
            gain.gain.setValueAtTime(0.08, start + 0.8);
            gain.gain.linearRampToValueAtTime(0, start + 0.85);
            oscillator.connect(gain).connect(context.destination);
            oscillator.start(start); oscillator.stop(start + 0.85);
            await Promise.race([new Promise(r => oscillator.onended = r),
              new Promise((_, reject) => setTimeout(() => reject(new Error('Synthetic tone timed out')), 1800))]);
          } finally { await context.close(); }
        }, frequency);
      } catch { toneError = 'Synthetic local playback did not complete'; }
      await delay(250); // Let delayed loopback packets arrive before the stop command.
      const sustainedFrom=Date.now();
      while(Date.now()-sustainedFrom<sustainMs){
        await delay(Math.min(1250, Math.max(0,sustainMs-(Date.now()-sustainedFrom))));
        const live=await read('get',{id});
        assert.equal(live.status,'recording','Recording stopped before the requested duration');
        assert.ok(!['stale','failed'].includes(live.recordingHealth),live.warning||'Recorder lost its durable heartbeat');
      }
      resumed = (await read('get', { id })).recordingElapsedMs;
      assert.ok(resumed > frozen + 100, 'Elapsed time did not progress after resume');
      evidence.push('Resume UI visible; authenticated elapsed time increased');
      assert.equal(await clickRecord('stop', '结束录音'), id);
      await waitForServerState(id, d => !ACTIVE_STATUSES.includes(d.status), 25000, 'stop');
      confirmedStop = true;
      await recording.waitFor({ state: 'hidden', timeout: 15000 });
      evidence.push('Stop confirmation accepted; recording UI exited');
    } finally {
      if (attemptedStart && !confirmedStop) {
        try { confirmedStop = await stopIfVisible(); } catch { /* Fall back to owned recording only. */ }
        if (!confirmedStop && id) try {
          const state=await read('get',{id});
          if(ACTIVE_STATUSES.includes(state.status)) await rpc('record',{id,action:'stop'},25000);
          confirmedStop=!ACTIVE_STATUSES.includes((await read('get',{id})).status);
        } catch { /* Report below. */ }
      }
    }

    const meeting = await read('get', { id });
    const tracks = meeting.tracks;
    assert.ok(meeting.recordingElapsedMs>=sustainMs,'Committed duration below test requirement');
    assert.ok(!meeting.warning,'Recorder reported an incomplete run');
    assert.deepEqual(tracks?.map(x => x.id).sort(), ['mic', 'system'], 'Expected exactly two original tracks');
    const output = {};
    let micSignal, tone;
    for (const track of tracks) {
      assert.equal(track.mime, 'audio/wav');
      const base = new URL(await page.evaluate(() => document.baseURI));
      const media = new URL(track.url.replace(/^\//, ''), base);
      assert.equal(media.origin, url.origin);
      assert.ok(media.pathname.endsWith('/api/meeting-workspace/media') &&
        media.searchParams.get('id') === id && media.searchParams.get('track') === track.id, 'Unexpected media route');
      const response = await page.request.head(media.href, { timeout: 5000, maxRedirects: 0 });
      const length = Number(response.headers()['content-length']);
      assert.ok(response.ok() && Number.isSafeInteger(length) && length >= 44 && length <= maxWavBytes, 'Unexpected WAV length');
      const samples = await page.request.get(media.href, { headers: { Range: 'bytes=0-' + (length - 1) }, timeout: 10000, maxRedirects: 0 });
      assert.equal(samples.status(), 206, 'Authenticated WAV range read failed');
      assert.equal(samples.headers()['content-range'], 'bytes 0-' + (length - 1) + '/' + length);
      const bytes = await samples.body();
      assert.equal(bytes.length, length);
      const wav = wavData(bytes);
      const { channels, sampleRate, bits, frames, durationMs } = wav;
      assert.ok(Math.abs(durationMs - meeting.recordingElapsedMs) <= 2, 'WAV duration does not match the active timeline');
      output[track.id] = { channels, sampleRate, bits, frames, durationMs, bytes: length };
      if (track.id === 'mic') {
        const rms = micBaseline(wav);
        if (rms >= 0.00003) micSignal = { baselineRms: rms, note: 'Non-DC mic signal before playback (not speech verification)' };
      } else tone = detectTone(wav);
      await samples.dispose();
    }
    if (sustainMs) {
      assert.ok(micSignal, 'No independently measured microphone signal');
      assert.ok(tone?.matchedWindows >= 2, toneError ?? 'Test tone not detected in system track');
    }
    console.log(JSON.stringify({ result: 'passed', meetingId: id, evidence, tracks: output,
      micEvidence: micSignal ?? null,
      systemTone: tone?.matchedWindows >= 2 ? { ...tone, status: 'detected' } : { status: 'not-verified', reason: toneError ?? 'Tone not detected' },
    }, null, 2));
  } finally {
    if (attemptedStart && !confirmedStop) {
      console.error('WARNING: UI stop was not confirmed. Shut down the isolated host now; closing the test browser does not stop capture.');
    }
    await browser.close();
  }
}

try {
  const { values } = parseArgs({ options: { log: { type: 'string' }, [confirmation]: { type: 'boolean' },
    headless: { type: 'boolean' }, 'sustain-seconds': { type: 'string' }, help: { type: 'boolean' } } });
  if (values.help) console.log(usage);
  else if (!values[confirmation] || !values.log) {
    console.error('Live capture disabled. Obtain explicit authorization for microphone and loopback recording before using this flag.');
    console.error(usage);
    process.exitCode = 2;
  } else {
    const seconds=Number(values['sustain-seconds']??0);
    assert.ok(Number.isInteger(seconds)&&seconds>=0&&seconds<=60,'sustain-seconds must be an integer between 0 and 60');
    await run({ logPath: values.log, headless: values.headless === true, sustainMs:seconds*1000 });
  }
} catch (error) {
  console.error(String(error.message).replace(/https?:\/\/[^\s)]+/gi, '[URL]'));
  process.exitCode = 1;
}
