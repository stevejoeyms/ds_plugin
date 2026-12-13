// 复现 openspec/changes/fix-audio-silence-verdicts/verification.md 里的证据。
//
//   node scripts/verify-audio-verdict.mjs probe
//       打开系统声音轨并播放内置提示音，打印整段峰值与判定（约 5 s，不写盘）。听到声音退出码为 0。
//
//   node scripts/verify-audio-verdict.mjs record --yes-record [目录] [秒数]
//       真实双轨录音，第 5 秒播放一段提示音，逐秒打印 telemetry.sysSilentMs。
//       会录到麦克风；WAV 留在目录里，由使用者自行清理。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRecorder, probeWithTestTone, testToneWave } from '../package/recorder.js';

const FLOOR = 10 ** (-55 / 20);
const mode = process.argv[2] || 'probe';

if (mode === 'probe') {
  const started = Date.now();
  const events = [];
  const result = await probeWithTestTone({
    durationMs: 4000,
    track: 'system',
    onTelemetry: value => events.push({ at: Date.now() - started, sysRms: value.sysRms }),
  });
  const rms = Number(result.telemetry?.sysRms);
  const heard = Number.isFinite(rms) && rms >= FLOOR;
  const unproven = Boolean(result.testTone?.played) && result.testTone?.matchesCapture === false;
  console.log(JSON.stringify({
    events,
    telemetry: result.telemetry,
    rms,
    threshold: FLOOR,
    heard,
    head: unproven ? '提示音没有进入采集设备' : heard ? '系统声音正常' : '未检测到声音',
    testTone: result.testTone,
    warnings: result.warnings,
  }, null, 1));
  process.exitCode = heard && !unproven ? 0 : 1;
} else if (mode === 'record') {
  if (!process.argv.includes('--yes-record')) {
    console.error('录音模式会录到麦克风，确认后加 --yes-record。');
    process.exit(2);
  }
  const at = process.argv.indexOf('--yes-record');
  const directory = process.argv[at + 1] && !process.argv[at + 1].startsWith('--')
    ? process.argv[at + 1]
    : path.join(os.tmpdir(), 'dsh-audio-verdict-' + Date.now());
  const seconds = Math.max(5, Math.min(120, Number(process.argv[at + 2]) || 8));
  const wav = path.join(os.tmpdir(), 'dsh-audio-verdict-tone-' + process.pid + '.wav');
  await fs.writeFile(wav, testToneWave());
  const recorder = createRecorder({});
  let summary = null;
  try {
    await recorder.start(directory, {});
    const started = Date.now();
    const samples = [];
    for (let i = 0; i < seconds; i++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const telemetry = recorder.health.telemetry || {};
      samples.push({
        at: Date.now() - started,
        recMs: Math.round(telemetry.ms || 0),
        sysRms: telemetry.sysRms,
        sysSilentMs: telemetry.sysSilentMs,
      });
      if (i === 4) {
        spawn('powershell.exe', ['-NoProfile', '-Command',
          "(New-Object Media.SoundPlayer '" + wav + "').PlaySync()"], { windowsHide: true, stdio: 'ignore' });
      }
    }
    summary = await recorder.stop();
    console.log(JSON.stringify({ directory, samples, status: summary.status, warnings: summary.warnings }, null, 1));
  } finally {
    await fs.rm(wav, { force: true });
  }
} else {
  console.error('用法：node scripts/verify-audio-verdict.mjs probe | record --yes-record [目录] [秒数]');
  process.exit(2);
}
