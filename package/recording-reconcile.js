import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';

export async function inspectWavFile(filePath) {
  const info = await fs.lstat(filePath);
  if (!info.isFile()) throw new Error('Expected a regular WAV file');
  if (info.size < 44) throw new Error('WAV file too small');
  const handle = await fs.open(filePath, 'r');
  try {
    const header = Buffer.alloc(Math.min(128, info.size));
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const id = (offset) => header.toString('ascii', offset, offset + 4);
    if (bytesRead < 44 || id(0) !== 'RIFF' || id(8) !== 'WAVE' || id(12) !== 'fmt ') {
      throw new Error('Invalid WAV header');
    }
    const riffSize = header.readUInt32LE(4);
    if (riffSize + 8 > info.size) throw new Error('Truncated RIFF container');
    const fmtSize = header.readUInt32LE(16);
    const channels = header.readUInt16LE(22);
    const sampleRate = header.readUInt32LE(24);
    const blockAlign = header.readUInt16LE(32);
    const bitsPerSample = header.readUInt16LE(34);
    if (!channels || !sampleRate || !blockAlign || !bitsPerSample || blockAlign !== (channels * bitsPerSample) >> 3) {
      throw new Error('Invalid WAV format fields');
    }
    let pos = 20 + fmtSize;
    let dataSize = 0;
    while (pos + 8 <= bytesRead) {
      const chunkId = id(pos);
      const chunkLen = header.readUInt32LE(pos + 4);
      if (chunkId === 'data') {
        if (pos + 8 + chunkLen > info.size) throw new Error('Truncated WAV data chunk');
        dataSize = chunkLen;
        break;
      }
      pos += 8 + chunkLen + (chunkLen & 1);
    }
    if (!dataSize || dataSize % blockAlign !== 0) throw new Error('Invalid WAV data alignment');
    const frames = dataSize / blockAlign;
    const durationMs = Math.round((frames / sampleRate) * 1000);
    return { size: info.size, channels, sampleRate, blockAlign, bitsPerSample, frames, durationMs };
  } finally {
    await handle.close();
  }
}

export async function sha256File(filePath) {
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  return hash.digest('hex');
}

/**
 * Validates an endpoint-captured system-playback.wav, verifies post-copy SHA-256,
 * checks timeline alignment against VDI elapsedMs, and publishes to `endpoint-system.wav`
 * + `bridge-session.json` so existing checkpoint v1 local files are never overwritten.
 */
export async function reconcileEndpointTrack({
  meetingDir,
  sourceWavPath,
  sessionId,
  generation = 1,
  expectedElapsedMs = 0,
  localStartedAtUtc = null,
  remoteStartedAtUtc = null,
  expectedSha256 = null,
}) {
  const wav = await inspectWavFile(sourceWavPath);
  const targetWav = path.join(meetingDir, 'endpoint-system.wav');
  const tmpWav = path.join(meetingDir, `endpoint-system.${process.pid}.tmp`);
  await fs.copyFile(sourceWavPath, tmpWav);
  const publishedSha256 = await sha256File(tmpWav);
  if (expectedSha256 && publishedSha256 !== expectedSha256) {
    await fs.rm(tmpWav, { force: true }).catch(() => {});
    throw new Error('Published endpoint WAV checksum mismatch');
  }
  await fs.rename(tmpWav, targetWav);

  const localStartMs = Date.parse(localStartedAtUtc || '');
  const remoteStartMs = Date.parse(remoteStartedAtUtc || '');
  const startOffsetMs = Number.isFinite(localStartMs) && Number.isFinite(remoteStartMs)
    ? remoteStartMs - localStartMs
    : 0;
  const driftMs = expectedElapsedMs > 0 ? Math.abs(wav.durationMs - expectedElapsedMs) : 0;
  const syncDegraded = Math.abs(startOffsetMs) > 500 || (expectedElapsedMs > 2000 && driftMs > Math.max(500, expectedElapsedMs * 0.05));

  const manifest = {
    version: 2,
    sessionId,
    generation,
    systemCaptureSource: 'endpoint',
    systemFile: 'endpoint-system.wav',
    sampleRate: wav.sampleRate,
    channels: wav.channels,
    bitsPerSample: wav.bitsPerSample,
    frames: wav.frames,
    remoteDurationMs: wav.durationMs,
    expectedElapsedMs,
    startOffsetMs,
    driftMs,
    syncQuality: syncDegraded ? 'degraded' : 'aligned',
    sha256: publishedSha256,
    reconciledAtUtc: new Date().toISOString(),
  };
  const manifestPath = path.join(meetingDir, 'bridge-session.json');
  const tmpManifest = `${manifestPath}.${process.pid}.tmp`;
  await fs.writeFile(tmpManifest, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  await fs.rename(tmpManifest, manifestPath);

  return {
    path: targetWav,
    manifestPath,
    manifest,
    warnings: syncDegraded ? ['RECORDER_BRIDGE_SYNC_DEGRADED'] : [],
  };
}
