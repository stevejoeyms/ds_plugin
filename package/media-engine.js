import { spawn } from 'node:child_process';
import { mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';

export const SAMPLE_RATE = 16000;
export const CHUNK_SAMPLES = 10 * SAMPLE_RATE;
const pcmSubtype = '0100000000001000800000aa00389b71';
const floatSubtype = '0300000000001000800000aa00389b71';
const invalid = () => Error('WAV/PCM 文件不完整或格式不受支持。需要 PCM 或 IEEE 浮点音频。');

async function readExactly(file, length, position, signal) {
  const buffer = Buffer.allocUnsafe(length);
  for (let at = 0; at < length;) {
    signal.throwIfAborted();
    const { bytesRead } = await file.read(buffer, at, length - at, position + at);
    if (!bytesRead) throw invalid();
    at += bytesRead;
  }
  return buffer;
}

function nativeFormat(rate, channels, bits, encoding, align = channels * (bits / 8)) {
  const float = encoding === 'ieee-float';
  if ((!float && encoding !== 'pcm') || !(float ? [32, 64] : [8, 16, 24, 32]).includes(bits) ||
    !Number.isInteger(channels) || channels < 1 || channels > 32 ||
    !Number.isInteger(rate) || rate < 1000 || rate > 384000 || align !== channels * (bits / 8)) throw invalid();
  return { rate, channels, bits, encoding, align };
}

function waveFormat(b, size) {
  if (b.length < 16) throw invalid();
  let tag = b.readUInt16LE(0);
  if (tag === 0xfffe) {
    if (b.length < 40 || b.readUInt16LE(16) < 22 || b.readUInt16LE(16) > size - 18 ||
      b.readUInt16LE(18) > b.readUInt16LE(14)) throw invalid();
    const subtype = b.toString('hex', 24, 40);
    tag = subtype === pcmSubtype ? 1 : subtype === floatSubtype ? 3 : 0;
  }
  const format = nativeFormat(b.readUInt32LE(4), b.readUInt16LE(2), b.readUInt16LE(14),
    tag === 1 ? 'pcm' : tag === 3 ? 'ieee-float' : '', b.readUInt16LE(12));
  if (b.readUInt32LE(8) !== format.rate * format.align) throw invalid();
  return format;
}

async function parseWave(file, size, signal) {
  const riff = await readExactly(file, 12, 0, signal);
  if (riff.toString('ascii', 0, 4) !== 'RIFF' || riff.toString('ascii', 8, 12) !== 'WAVE' ||
    size !== riff.readUInt32LE(4) + 8) throw invalid();
  let format, start, bytes;
  for (let offset = 12; offset < size;) {
    if (size - offset < 8) throw invalid();
    const header = await readExactly(file, 8, offset, signal);
    const tag = header.toString('ascii', 0, 4), n = header.readUInt32LE(4);
    const data = offset + 8;
    offset = data + n + (n % 2);
    if (offset > size) throw invalid();
    if (tag === 'fmt ') {
      if (format) throw invalid();
      format = waveFormat(await readExactly(file, Math.min(n, 40), data, signal), n);
    } else if (tag === 'data') {
      if (start !== undefined) throw invalid();
      start = data;
      bytes = n;
    }
  }
  if (!format || !bytes || bytes % format.align) throw invalid();
  return { format, start, bytes };
}

function ffmpegDecode(path, target, extension, signal) {
  signal.throwIfAborted();
  return new Promise((done, reject) => {
    const child = spawn('ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror', '-n',
      // Do not let a file masquerade as a playlist or reference network media.
      '-protocol_whitelist', 'file', '-f', extension === '.mp3' ? 'mp3' : 'mov',
      ...(extension === '.mp4' ? ['-enable_drefs', '0'] : []), '-i', path,
      '-map', '0:a:0', '-vn', '-sn', '-dn', '-ar', String(SAMPLE_RATE), '-ac', '1',
      '-c:a', 'pcm_s16le', '-f', 's16le', target,
    ], { signal, stdio: 'ignore', windowsHide: true });
    let error;
    child.once('error', e => { error = e; });
    child.once('close', code => {
      if (signal.aborted) reject(signal.reason);
      else if (error?.code === 'ENOENT') reject(Error('MP3/MP4 转写需要在 DSH 宿主安装 ffmpeg 并加入 PATH。'));
      else if (error || code !== 0) reject(Error('ffmpeg 无法解码 MP3/MP4 的首条音轨。请检查文件或转换为 WAV。'));
      else done();
    });
  });
}

function stamp(s) {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].map(String).join(':');
}

function sampleReader(bits, encoding) {
  if (encoding === 'ieee-float') return bits === 32 ? (b, i) => b.readFloatLE(i) : (b, i) => b.readDoubleLE(i);
  if (bits === 8) return (b, i) => (b[i] - 128) / 128;
  if (bits === 16) return (b, i) => b.readInt16LE(i) / 32768;
  if (bits === 24) return (b, i) => b.readIntLE(i, 3) / 8388608;
  return (b, i) => b.readInt32LE(i) / 2147483648;
}

export function writeSample(buffer, sample, value) {
  buffer.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(value))), sample * 2);
}

function makeReader(file, { format, start, bytes }) {
  const { rate, align, channels, bits, encoding } = format;
  const sourceFrames = bytes / align;
  const sampleCount = Math.ceil(sourceFrames * SAMPLE_RATE / rate);
  const readSample = sampleReader(bits, encoding);
  return { sampleCount, async read(first, count, signal) {
    const pcm = Buffer.alloc(count * 2);
    if (rate === SAMPLE_RATE && channels === 1 && encoding === 'pcm' && bits === 16) {
      return readExactly(file, pcm.length, start + first * 2, signal);
    }
    // Each read is bounded to roughly one second of source PCM. Use absolute sample
    // indices so boundaries are deterministic and a resumed job needs no filter state.
    for (let cursor = 0; cursor < count; cursor += SAMPLE_RATE) {
      const n = Math.min(SAMPLE_RATE, count - cursor), out = first + cursor;
      const left = Math.floor(out * rate / SAMPLE_RATE);
      const right = Math.min(sourceFrames, Math.floor((out + n) * rate / SAMPLE_RATE) + 2);
      const raw = await readExactly(file, (right - left) * align, start + left * align, signal);
      const mono = new Float64Array(right - left);
      for (let j = 0; j < mono.length; j++) {
        let sum = 0;
        for (let ch = 0; ch < channels; ch++) {
          const sample = readSample(raw, j * align + ch * (bits / 8));
          sum += Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
        }
        mono[j] = sum / channels;
      }
      for (let j = 0; j < n; j++) {
        const start = (out + j) * rate / SAMPLE_RATE - left;
        const p = Math.floor(start);
        let value;
        if (rate <= SAMPLE_RATE) {
          value = mono[p] + ((mono[p + 1] ?? mono[p]) - mono[p]) * (start - p);
        } else {
          // Integrate over the source interval before downsampling to reduce aliasing.
          const end = Math.min(mono.length, (out + j + 1) * rate / SAMPLE_RATE - left);
          let sum = 0;
          for (let k = p; k < end; k++) sum += mono[k] * (Math.min(k + 1, end) - Math.max(k, start));
          value = sum / (end - start);
        }
        writeSample(pcm, cursor + j, value * 32768);
      }
    }
    return pcm;
  } };
}

// Paths are selected by the worker/media store, not by a remote URL. Sources are
// always opened read-only. For compressed media a private, disposable PCM spool
// provides deterministic seek/resume; originals are never rewritten.
export async function openTrack(track, signal) {
  signal.throwIfAborted();
  const path = await realpath(resolve(track.path));
  const extension = extname(track.path).toLowerCase();
  const source = await open(path, 'r');
  let decoded, spool;
  const close = async () => {
    try { await Promise.all([source.close(), decoded?.close()]); }
    finally { if (spool) await rm(spool, { recursive: true, force: true }); }
  };
  try {
    const stats = await source.stat({ bigint: true });
    const size = Number(stats.size);
    if (!stats.isFile() || !Number.isSafeInteger(size) || !size) throw invalid();
    const fingerprint = stamp(stats);
    const verify = async () => {
      if (stamp(await source.stat({ bigint: true })) !== fingerprint) throw Error('音轨文件已更改，无法继续原任务。');
    };
    let layout;
    if (extension === '.mp3' || extension === '.mp4') {
      spool = await mkdtemp(join(tmpdir(), 'dsh-meeting-asr-'));
      const target = join(spool, 'decoded.pcm');
      await ffmpegDecode(path, target, extension, signal);
      await verify();
      decoded = await open(target, 'r');
      const { size: bytes } = await decoded.stat();
      if (!bytes || bytes % 2) throw invalid();
      layout = { format: nativeFormat(SAMPLE_RATE, 1, 16, 'pcm'), start: 0, bytes };
    } else if (extension === '.raw' || extension === '.pcm') {
      const { sampleRate, channels, bitsPerSample, encoding } = track;
      const format = nativeFormat(sampleRate, channels, bitsPerSample, encoding);
      if (size % format.align) throw invalid();
      layout = { format, start: 0, bytes: size };
    } else {
      layout = await parseWave(source, size, signal);
    }
    return { ...makeReader(decoded ?? source, layout), identity: [path, fingerprint, layout], verify, close };
  } catch (error) {
    await close();
    throw error;
  }
}

// Missing regions are silence, not attenuation; active tracks are averaged.
export async function mixWindow(tracks, first, count, signal) {
  const sums = new Float64Array(count), active = new Uint32Array(count);
  for (const track of tracks) {
    const left = Math.max(first, track.offset), right = Math.min(first + count, track.end);
    if (left >= right) continue;
    await track.verify();
    const pcm = await track.read(left - track.offset, right - left, signal);
    for (let i = left - first, p = 0; p < pcm.length; i++, p += 2) {
      sums[i] += pcm.readInt16LE(p);
      active[i]++;
    }
  }
  const mixed = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i++) if (active[i]) writeSample(mixed, i, sums[i] / active[i]);
  return mixed;
}
