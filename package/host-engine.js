import { createHash } from 'node:crypto';
import { CHUNK_SAMPLES, SAMPLE_RATE, mixWindow, openTrack } from './media-engine.js';

const PROVIDER = 'sensevoice-local';
const MAX_DATA = 30 * 32000;

export function readWave(data) {
  if (typeof data !== 'string' || data.length > 1340000) throw Error('WAV 最长 30 秒。');
  const wav = Buffer.from(data, 'base64');
  if (data !== wav.toString('base64') || wav.length < 44 || wav.toString('ascii',0,4) !== 'RIFF' || wav.toString('ascii',8,12) !== 'WAVE' || wav.readUInt32LE(4) !== wav.length-8) throw Error('无效的 WAV 文件。');
  let format, pcm;
  for (let i=12; i<wav.length;) {
    if (i+8>wav.length) throw Error('WAV 区块不完整。');
    const tag = wav.toString('ascii', i, i+4), n=wav.readUInt32LE(i+4), end=i+8+n;
    if (end+(n%2)>wav.length) throw Error('WAV 区块不完整。');
    if (tag==='fmt ') { if (format) throw Error('WAV 格式区块重复。'); format=wav.subarray(i+8,end); }
    if (tag==='data') { if (pcm) throw Error('WAV 数据区块重复。'); pcm=wav.subarray(i+8,end); }
    i=end+(n%2);
  }
  if (!format || format.length<16 || format.readUInt16LE(0)!==1 || format.readUInt16LE(2)!==1 || format.readUInt32LE(4)!==16000 || format.readUInt32LE(8)!==32000 || format.readUInt16LE(12)!==2 || format.readUInt16LE(14)!==16 || !pcm?.length || pcm.length%2 || pcm.length>MAX_DATA) throw Error('需要 16 kHz、16 位、单声道、最长 30 秒的 PCM WAV。');
  return pcm;
}

function encodeWave(pcm) {
  const wave = Buffer.alloc(44 + pcm.length);
  wave.write('RIFF',0); wave.writeUInt32LE(wave.length-8,4); wave.write('WAVEfmt ',8);
  wave.writeUInt32LE(16,16); wave.writeUInt16LE(1,20); wave.writeUInt16LE(1,22);
  wave.writeUInt32LE(16000,24); wave.writeUInt32LE(32000,28); wave.writeUInt16LE(2,32);
  wave.writeUInt16LE(16,34); wave.write('data',36); wave.writeUInt32LE(pcm.length,40); pcm.copy(wave,44);
  return wave;
}

const localState = snapshot => snapshot?.providers?.find(p => p.id === PROVIDER && p.location === 'host-local')?.preparation;
const safeReasons = new Set(['http','network','timeout','integrity','storage','unknown']);
function speechStatus(state) {
  if (!state) return { phase:'unavailable' };
  const reason = state.download?.reason;
  const { phase, step } = state;
  const total = Number(state.totalBytes), done = Number(state.completedBytes);
  const progress = Number.isFinite(total) && total > 0 && Number.isFinite(done)
    ? { percent: Math.min(100, Math.round(done / total * 100)) } : {};
  return {
    phase,
    ...(typeof step === 'string' && /^[a-z]{1,20}$/.test(step) ? { step } : {}),
    ...(safeReasons.has(reason) ? { reason } : {}),
    ...progress,
  };
}

export function getLocalSpeechStatus(ctx, localAsr = ctx?.localAsr) {
  const host = localState(ctx?.get?.('speechToText')?.snapshot?.());
  if (host) return speechStatus(host);
  if (localAsr) return localAsr.status();
  return { phase: 'unavailable' };
}

export function prepareLocalSpeech(ctx, payload = {}, localAsr = ctx?.localAsr) {
  const speech = ctx?.get?.('speechToText');
  const state = localState(speech?.snapshot?.());
  if (state) {
    const start = ['unprepared','failed','cancelled'].includes(state.phase);
    if (start) speech.prepare(PROVIDER);
    return { ...speechStatus(localState(speech.snapshot())), started:start };
  }
  if (localAsr?.supported) {
    return localAsr.startDownload({
      mirrorUrl: payload?.mirrorUrl,
      localPath: payload?.localPath,
    });
  }
  throw Error('宿主未启用官方语音输入 / 本机 SenseVoice。');
}

export function cancelLocalSpeech(ctx, localAsr = ctx?.localAsr) {
  const host = localState(ctx?.get?.('speechToText')?.snapshot?.());
  if (host) return speechStatus(host);
  if (localAsr?.supported) return localAsr.cancelDownload();
  return getLocalSpeechStatus(ctx, localAsr);
}

function notReady(state) {
  const { phase, reason } = speechStatus(state);
  return Error('本机 SenseVoice 未就绪（' + phase + (reason ? '/' + reason : '') + '）。请检查语音准备状态后重试。');
}

export async function transcribeWave(ctx, data, signal) {
  const pcm = readWave(data);
  const speech = ctx.get('speechToText');
  const initial = localState(speech?.snapshot());
  if (!initial) throw Error('宿主未启用官方语音输入 / 本机 SenseVoice；原音未发送外部 ASR。');
  if (!['ready','standby'].includes(initial.phase)) {
    if (['unprepared','failed','cancelled'].includes(initial.phase)) throw notReady(initial);
    let ready = false;
    for await (const snapshot of speech.follow(signal)) {
      const state = localState(snapshot);
      if (['ready','standby'].includes(state?.phase)) { ready = true; break; }
      if (!state || ['failed','cancelled','unprepared'].includes(state.phase)) throw notReady(state);
    }
    signal.throwIfAborted();
    if (!ready) throw notReady(localState(speech.snapshot()));
  }
  signal.throwIfAborted();
  const lines = [];
  // Each time marker is the true start of its audio segment, not a guessed word timestamp.
  for (let offset = 0; offset < pcm.length; offset += 10 * 32000) {
    const audio = encodeWave(pcm.subarray(offset,offset+10*32000));
    const spec = speech.resolve({providerId:PROVIDER,audio,language:'auto'});
    if (spec?.provider?.info?.id !== PROVIDER || spec.provider.info.location !== 'host-local') throw Error('本机 ASR 不可用。');
    const {text} = await speech.transcribe(spec,signal);
    if (typeof text === 'string' && text.trim()) lines.push('[00:' + String(offset/32000).padStart(2,'0') + '] ' + text.replace(/\s+/g,' ').trim());
  }
  if (!lines.length) throw Error('识别未返回有效语音。');
  return lines.join('\n');
}

const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const selected = (snapshot, id) => snapshot?.providers?.find(p => p.id === id);

export function normalizeExternalAsrUrl(raw) {
  if (!nonempty(raw)) return '';
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return '';
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname || parsed.hash) return '';
  parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  return parsed.toString().replace(/\/+$/, '');
}

const EXTERNAL_ASR_PROTOCOLS = new Set(['auto', 'openai-transcriptions', 'openai-chat-audio']);

export function resolveExternalAsrProtocol(baseUrl, model, protocol = 'auto') {
  const mode = nonempty(protocol) ? protocol.trim() : 'auto';
  if (!EXTERNAL_ASR_PROTOCOLS.has(mode)) throw Error('不支持的外部 ASR 协议模式。');
  if (mode !== 'auto') return mode;
  const lowerUrl = String(baseUrl || '').toLowerCase();
  const pathOnly = (() => { try { return new URL(lowerUrl).pathname.replace(/\/+$/, ''); } catch { return lowerUrl; } })();
  if (pathOnly.endsWith('/chat/completions') || lowerUrl.includes('compatible-mode') || /^qwen.*asr/i.test(String(model || '').trim())) {
    return 'openai-chat-audio';
  }
  return 'openai-transcriptions';
}

function externalAsrConfig(settings) {
  const baseUrl = normalizeExternalAsrUrl(settings?.externalAsrBaseUrl);
  const apiKey = nonempty(settings?.externalAsrApiKey) ? settings.externalAsrApiKey.trim() : '';
  const model = nonempty(settings?.externalAsrModel) ? settings.externalAsrModel.trim() : '';
  const rawProtocol = settings?.externalAsrProtocol == null || settings.externalAsrProtocol === '' ? 'auto' : String(settings.externalAsrProtocol).trim();
  if (!EXTERNAL_ASR_PROTOCOLS.has(rawProtocol)) throw Error('不支持的外部 ASR 协议模式。');
  if (!baseUrl) throw Error('请在会议设置中填写有效的外部 ASR API Base URL（http/https）。');
  if (!apiKey) throw Error('请在会议设置中填写外部 ASR API Key。');
  if (!model) throw Error('请在会议设置中填写外部 ASR 模型名称（如 whisper-1）。');
  return { baseUrl, apiKey, model, protocol: resolveExternalAsrProtocol(baseUrl, model, rawProtocol) };
}

function scrubExternalAsrText(raw, apiKey) {
  let out = String(raw || '');
  if (nonempty(apiKey)) {
    out = out.split(apiKey).join('[REDACTED]');
    try {
      const enc = encodeURIComponent(apiKey);
      if (enc && enc !== apiKey) out = out.split(enc).join('[REDACTED]');
    } catch {}
  }
  return out
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[a-zA-Z0-9_-]{8,}/g, 'sk-[REDACTED]')
    .replace(/https?:\/\/\S+/gi, '[URL]')
    .replace(/[a-zA-Z]:\\[^\s"']+|\/(?:Users|home|tmp|var|etc)\/[^\s"']+/g, '[PATH]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function buildExternalAsrEndpoint(baseUrl, protocol) {
  const endpoint = new URL(baseUrl);
  const clean = endpoint.pathname.replace(/\/+$/, '');
  const suffix = protocol === 'openai-chat-audio' ? '/chat/completions' : '/audio/transcriptions';
  endpoint.pathname = clean.endsWith(suffix) ? clean : clean + suffix;
  return endpoint;
}

function extractChatAudioText(data) {
  const msg = data?.choices?.[0]?.message;
  if (!msg || typeof msg !== 'object') throw Error('外部 ASR 响应缺少 choices[0].message。');
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .map(part => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }
  if (typeof msg.audio?.transcript === 'string') return msg.audio.transcript;
  throw Error('外部 ASR 响应缺少有效的文本内容。');
}

async function requestExternalAsr(cfg, wavBuffer, signal, timeoutMs = 60000) {
  const endpoint = buildExternalAsrEndpoint(cfg.baseUrl, cfg.protocol);
  const headers = { Authorization: 'Bearer ' + cfg.apiKey };
  let body;
  if (cfg.protocol === 'openai-chat-audio') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({
      model: cfg.model,
      messages: [{
        role: 'user',
        content: [{
          type: 'input_audio',
          input_audio: { data: `data:audio/wav;base64,${Buffer.from(wavBuffer).toString('base64')}`, format: 'wav' },
        }],
      }],
      stream: false,
    });
  } else {
    const form = new FormData();
    form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'chunk.wav');
    form.append('model', cfg.model);
    form.append('response_format', 'json');
    body = form;
  }
  const reqSignal = typeof AbortSignal?.timeout === 'function'
    ? (signal && typeof AbortSignal?.any === 'function' ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs))
    : signal;
  let res;
  try {
    res = await fetch(endpoint.toString(), { method: 'POST', headers, body, signal: reqSignal });
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    throw Error('外部 ASR 网络请求失败：' + scrubExternalAsrText(err?.message || 'network error', cfg.apiKey));
  }
  if (!res.ok) {
    const bodyText = scrubExternalAsrText(await res.text().catch(() => ''), cfg.apiKey);
    throw Error('外部 ASR 请求失败（HTTP ' + res.status + '）：' + bodyText);
  }
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const raw = await res.text().catch(() => '');
  if (ct.includes('text/html') || /^\s*<!doctype\s+html|^\s*<html/i.test(raw)) {
    throw Error('外部 ASR 返回了非预期的 HTML 响应，请检查 API Base URL 与鉴权配置。');
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw Error('外部 ASR 返回了无效的 JSON 响应。');
  }
  if (cfg.protocol === 'openai-chat-audio') return extractChatAudioText(data);
  if (typeof data?.text !== 'string') throw Error('外部 ASR 响应缺少有效的 text 字段。');
  return data.text;
}

export async function testExternalAsr(settings, signal) {
  const cfg = externalAsrConfig(settings);
  const silentWav = encodeWave(Buffer.alloc(8000));
  const started = Date.now();
  await requestExternalAsr(cfg, silentWav, signal, 10000);
  return { ok: true, protocol: cfg.protocol, model: cfg.model, latencyMs: Math.max(0, Date.now() - started) };
}

async function transcribeExternalChunk(cfg, wavBuffer, signal) {
  return requestExternalAsr(cfg, wavBuffer, signal, 60000);
}

async function withTimeout(promise, ms, label, signal) {
  if (!Number.isFinite(ms) || ms <= 0) return promise;
  let timer, onAbort;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(Error(label + '超时。'), { code: 'ERR_LLM_TIMEOUT', retryable: true })), ms);
  });
  const abortPromise = signal
    ? new Promise((_, reject) => {
        if (signal.aborted) reject(signal.reason ?? Error('已取消'));
        else {
          onAbort = () => reject(signal.reason ?? Error('已取消'));
          signal.addEventListener('abort', onAbort, { once: true });
        }
      })
    : null;
  try {
    return await Promise.race([promise, timeoutPromise, ...(abortPromise ? [abortPromise] : [])]);
  } finally {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

export async function listEngineOptions(ctx) {
  const speech = ctx.get('speechToText');
  const asrProviders = (speech?.listProviders?.() ?? speech?.snapshot?.()?.providers ?? [])
    .filter(p => nonempty(p.id) && nonempty(p.location))
    .map(p => ({ id: p.id, label: p.name ?? p.label ?? p.id, location: p.location }));
  const llm = ctx.get('llm');
  const providers = (llm?.listProviders?.() ?? []).filter(p => nonempty(p.id));
  const settled = await Promise.allSettled(providers.map(async p => {
    const models = await withTimeout(Promise.resolve(llm.listModels(p.id)), 4000, '读取模型列表');
    if (!Array.isArray(models)) throw Error('模型目录格式无效。');
    const pLabel = p.name ?? p.label ?? p.id;
    return models.filter(m => nonempty(m?.id)).map(m => ({
      provider: p.id,
      model: m.id,
      label: '[' + pLabel + '] ' + (m.name ?? m.label ?? m.id),
    }));
  }));
  const models = [];
  const providerErrors = [];
  settled.forEach((res, idx) => {
    const p = providers[idx];
    if (res.status === 'fulfilled') models.push(...res.value);
    else providerErrors.push({ provider: p.id, label: p.name ?? p.label ?? p.id, message: '无法读取模型列表（请检查网络或授权）。' });
  });
  return { asrProviders, models, ...(providerErrors.length ? { providerErrors } : {}) };
}

function requireSpeechProvider(info, id, allowAudioUpload) {
  if (!info || info.id !== id || !nonempty(info.location)) throw Error('选定的 ASR 提供方不可用；不会切换到其他提供方。');
  if (info.location !== 'host-local' && !allowAudioUpload) throw Error('选定的 ASR 不在 DSH 宿主本机；未明确允许上传原音。');
  return info;
}

async function awaitSpeechReady(speech, initial, id, location, allowAudioUpload, signal) {
  const check = info => {
    requireSpeechProvider(info, id, allowAudioUpload);
    if (info.location !== location) throw Error('选定的 ASR 提供方位置已更改。');
    const state = info.preparation;
    if (!state || ['ready', 'standby'].includes(state.phase)) return true;
    if (['unprepared', 'failed', 'cancelled'].includes(state.phase)) {
      throw Error('选定的 ASR 提供方未就绪（' + state.phase + '）。请完成语音准备后重试。');
    }
    return false;
  };
  if (check(initial)) return;
  for await (const snapshot of speech.follow(signal)) {
    signal.throwIfAborted();
    if (check(selected(snapshot, id))) return;
  }
  signal.throwIfAborted();
  throw Error('选定的 ASR 提供方未就绪。');
}

function timeMarker(sample) {
  const elapsed = Math.floor(sample / SAMPLE_RATE);
  const pad = n => String(n).padStart(2, '0');
  return (elapsed >= 3600 ? Math.floor(elapsed / 3600) + ':' : '') +
    pad(Math.floor(elapsed / 60) % 60) + ':' + pad(elapsed % 60);
}

function* separateWindows(tracks) {
  const next = tracks.map(t => t.offset);
  for (;;) {
    let index = -1;
    for (let i = 0; i < tracks.length; i++) {
      if (next[i] < tracks[i].end && (index < 0 || next[i] < next[index])) index = i;
    }
    if (index < 0) return;
    const track = tracks[index], first = next[index], count = Math.min(CHUNK_SAMPLES, track.end - first);
    yield { first, count, track, index };
    next[index] += count;
  }
}

function* mixedWindows(tracks) {
  const end = Math.max(...tracks.map(t => t.end));
  for (let first = Math.min(...tracks.map(t => Math.floor(t.offset / CHUNK_SAMPLES) * CHUNK_SAMPLES)); first < end;) {
    if (tracks.some(t => t.offset < first + CHUNK_SAMPLES && t.end > first)) {
      yield { first, count: Math.min(CHUNK_SAMPLES, end - first) };
      first += CHUNK_SAMPLES;
    } else {
      first = Math.min(...tracks.filter(t => t.offset >= first).map(t => Math.floor(t.offset / CHUNK_SAMPLES) * CHUNK_SAMPLES));
    }
  }
}

// The checkpoint is worker-owned durable state. Only settled chunks, including
// silent results, advance it. A crash before save completes can replay one chunk.
export async function transcribeTracks(ctx, { tracks, settings, checkpoint, saveCheckpoint, localAsr }, signal = new AbortController().signal) {
  signal.throwIfAborted();
  if (!Array.isArray(tracks) || !tracks.length || typeof saveCheckpoint !== 'function') throw Error('转写需要音轨及检查点保存回调。');
  const ids = new Set();
  const inputs = tracks.map(track => {
    if (!nonempty(track?.id) || !nonempty(track.path) || ids.has(track.id)) throw Error('转写音轨缺少文件或具有重复 ID。');
    ids.add(track.id);
    const offset = (track.offsetMs ?? 0) * (SAMPLE_RATE / 1000);
    if ((track.offsetMs != null && typeof track.offsetMs !== 'number') || !Number.isSafeInteger(offset) || offset < 0) throw Error('无效的音轨时间偏移。');
    return { ...track, offset };
  });
  const id = settings?.asrProvider;
  if (!nonempty(id)) throw Error('请在会议设置中选择 ASR 提供方。');
  const isExternalApi = id === 'external-api';
  const extCfg = isExternalApi ? externalAsrConfig(settings) : null;
  const allowAudioUpload = settings.allowAudioUpload === true, mix = settings.mixTracks === true && inputs.length > 1;
  if (isExternalApi && !allowAudioUpload) throw Error('使用外部 ASR 前必须单独允许音频外发。');
  const speech = isExternalApi ? null : ctx?.get?.('speechToText');
  const effectiveLocalAsr = localAsr ?? ctx?.localAsr;
  const hostSelected = isExternalApi ? null : selected(speech?.snapshot?.(), id);
  const resumePluginLocal = id === PROVIDER && checkpoint?.version === 2;
  if (resumePluginLocal && !effectiveLocalAsr?.supported) throw Error('本机转写检查点指定的运行环境不可用，请恢复本机模型或重新开始转写。');
  const usePluginLocal = !isExternalApi && id === PROVIDER && Boolean(effectiveLocalAsr?.supported) && (resumePluginLocal || !hostSelected);
  const initial = isExternalApi
    ? { id: 'external-api', location: 'external-api', languages: ['auto'] }
    : usePluginLocal
      ? { id: PROVIDER, location: 'plugin-local', languages: ['auto'] }
      : requireSpeechProvider(hostSelected, id, allowAudioUpload);
  const location = initial.location;
  const language = initial.languages?.includes('auto') ? 'auto' : initial.languages?.[0] ?? 'auto';
  const opened = [];
  try {
    for (const track of inputs) {
      const reader = await openTrack(track, signal);
      opened.push({ ...reader, id: track.id, offset: track.offset, end: track.offset + reader.sampleCount });
      if (!Number.isSafeInteger(opened.at(-1).end)) throw Error('音轨时间超过可支持范围。');
    }
    const hasCheckpoint = Boolean(checkpoint && Object.keys(checkpoint).length);
    let localVersion;
    if (usePluginLocal) {
      if (hasCheckpoint && (checkpoint.version !== 2 || !/^[a-f0-9]{64}$/.test(checkpoint.assetId ?? ''))) {
        throw Error('本机转写检查点缺少可信模型版本，请重新开始转写。');
      }
      await effectiveLocalAsr.waitReady?.(signal, checkpoint?.assetId);
      signal.throwIfAborted();
      localVersion = await effectiveLocalAsr.pinVersion(checkpoint?.assetId);
      if (!localVersion || !/^[a-f0-9]{64}$/.test(localVersion.id ?? '') ||
          (hasCheckpoint && localVersion.id !== checkpoint.assetId)) {
        throw Error('无法锁定本机转写模型版本。');
      }
    }
    const format = usePluginLocal ? { version: 2, assetId: localVersion.id } : { version: 1 };
    const key = createHash('sha256').update(JSON.stringify([
      id, location, language, mix, SAMPLE_RATE, CHUNK_SAMPLES,
      ...(usePluginLocal ? [localVersion.id] : []),
      ...(extCfg ? [extCfg.baseUrl, extCfg.model, extCfg.protocol] : []),
      opened.map(t => [t.id, t.offset, t.identity]),
    ])).digest('hex');
    const cp = hasCheckpoint ? checkpoint : { ...format, key, next: 0, lines: [] };
    if (cp.version !== format.version || cp.key !== key || !Number.isSafeInteger(cp.next) || cp.next < 0 ||
      !Array.isArray(cp.lines) || cp.lines.length > cp.next || cp.lines.some(line => typeof line !== 'string')) {
      throw Error('转写检查点不匹配。音轨、设置或格式已更改，请重新开始转写。');
    }
    const windows = [...(mix ? mixedWindows(opened) : separateWindows(opened))];
    const total = windows.length;
    const lines = [...cp.lines];
    if (cp.next > total) throw Error('转写检查点超出音轨范围。');
    if (usePluginLocal && !hasCheckpoint) {
      await saveCheckpoint({ ...format, key, next: 0, total, lines: [] });
    }
    let cursor = 0, ready = isExternalApi || usePluginLocal;
    for (const window of windows) {
      signal.throwIfAborted();
      const current = cursor++;
      if (current < cp.next) continue;
      if (!ready) {
        await awaitSpeechReady(speech, initial, id, location, allowAudioUpload, signal);
        ready = true;
      }
      const { first, count, track, index } = window;
      let pcm;
      if (track) {
        await track.verify();
        pcm = await track.read(first - track.offset, count, signal);
      } else pcm = await mixWindow(opened, first, count, signal);
      signal.throwIfAborted();
      let text = '';
      if (isExternalApi) {
        text = await transcribeExternalChunk(extCfg, encodeWave(pcm), signal);
      } else if (usePluginLocal) {
        text = await localVersion.transcribeWavBytes(encodeWave(pcm), signal);
      } else {
        const spec = speech.resolve({ providerId: id, audio: encodeWave(pcm), language });
        if (requireSpeechProvider(spec?.provider?.info, id, allowAudioUpload).location !== location) {
          throw Error('选定的 ASR 提供方位置已更改。');
        }
        ({ text } = await speech.transcribe(spec, signal));
      }
      signal.throwIfAborted();
      if (nonempty(text)) {
        const channel = !mix && opened.length > 1 ? '音轨' + (index + 1) + '：' : '';
        lines.push('[' + timeMarker(first) + '] ' + channel + text.replace(/\s+/g, ' ').trim());
      }
      await saveCheckpoint({ ...format, key, next: cursor, total, lines: [...lines] });
    }
    await Promise.all(opened.map(track => track.verify()));
    signal.throwIfAborted();
    if (!lines.length) throw Error('识别未返回有效语音。');
    return lines.join('\n');
  } finally {
    await Promise.all(opened.map(track => track.close()));
  }
}

export function estimateTokens(text) {
  const value = typeof text === 'string' ? text : '';
  let ascii = 0, nonAscii = 0;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) <= 0x7f) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii * 0.35 + nonAscii * 1.3) + 16;
}

function pickLowestReasoningEffort(info) {
  const efforts = info?.reasoning?.efforts;
  if (!Array.isArray(efforts) || !efforts.length) return undefined;
  for (const candidate of ['off', 'minimal', 'low']) {
    if (efforts.includes(candidate)) return candidate;
  }
  return undefined;
}

function mapLlmFailure(rawTag, kind) {
  const tag = typeof rawTag === 'string' && /^[a-z0-9_./-]{1,80}$/i.test(rawTag) ? rawTag : (kind || 'unknown');
  const upper = tag.toUpperCase();
  if (/(AUTH|CREDENTIAL|SIGN_IN|UNAUTHORIZED|401|403)/.test(upper)) {
    return { message: '纪要模型授权无效或已过期（' + tag + '），请在 DSH 模型设置中重新登录或检查密钥。', code: 'ERR_LLM_AUTH', retryable: false };
  }
  if (/(QUOTA|INSUFFICIENT|402)/.test(upper)) {
    return { message: '纪要模型额度不足（' + tag + '），请检查当前订阅或账户余额。', code: 'ERR_LLM_QUOTA', retryable: false };
  }
  if (/(RATE_LIMIT|429|TOO_MANY)/.test(upper)) {
    return { message: '纪要模型触发限流（' + tag + '），请稍后重试。', code: 'ERR_LLM_RATE_LIMIT', retryable: true };
  }
  if (/(UNKNOWN_MODEL|INVALID_CONFIG|MODEL_NOT_FOUND|404)/.test(upper)) {
    return { message: '选定的纪要模型当前不可用（' + tag + '），请在设置中重新选择模型。', code: 'ERR_LLM_MODEL', retryable: false };
  }
  if (kind === 'max-tokens' || /MAX_TOKENS|LENGTH/.test(upper)) {
    return { message: '纪要模型输出达到长度上限（' + tag + '），将尝试自动缩小分段后重试。', code: 'ERR_LLM_MAX_TOKENS', retryable: false };
  }
  if (/(TIMEOUT|TRANSPORT|NETWORK|ECONN|ETIMEDOUT|502|503|504)/.test(upper)) {
    return { message: '纪要模型连接或响应超时（' + tag + '），请检查网络后重试。', code: 'ERR_LLM_TRANSPORT', retryable: true };
  }
  return { message: '纪要模型未正常完成（' + tag + '）。请检查选定模型的授权、网络和输出额度。', code: 'ERR_LLM_FAILED', retryable: false };
}

export async function generateMinutes(ctx, { system, prompt }, signal, settings, timeouts = {}) {
  if (settings?.allowTranscriptUpload !== true) throw Object.assign(Error('未明确允许上传转写文本，无法生成纪要。'), { code: 'ERR_UPLOAD_DISABLED' });
  const route = { provider: settings.summaryProvider, model: settings.summaryModel };
  if (!nonempty(route.provider) || !nonempty(route.model)) throw Object.assign(Error('请在会议设置中选择固定纪要模型。'), { code: 'ERR_MODEL_UNCONFIGURED' });
  signal?.throwIfAborted?.();
  const llm = ctx.get('llm');
  if (!llm) throw Object.assign(Error('DSH 纪要模型服务不可用。'), { code: 'ERR_LLM_UNAVAILABLE' });
  const resolveMs = timeouts.resolveMs ?? 15000;
  const firstTokenMs = timeouts.firstTokenMs ?? 45000;
  const idleMs = timeouts.idleMs ?? 45000;
  const totalMs = timeouts.totalMs ?? 180000;
  const info = await withTimeout(llm.resolveModelInfo(route.provider, route.model, signal), resolveMs, '读取模型信息', signal);
  signal?.throwIfAborted?.();
  const window = Number.isFinite(info?.context?.contextWindow) && info.context.contextWindow > 0 ? info.context.contextWindow : 16384;
  const maxTokens = Math.max(512, Math.min(info?.defaultMaxTokens ?? 16384, 16384, Math.floor(window * 0.45)));
  const sysTokens = estimateTokens(system);
  const promptTokens = estimateTokens(prompt);
  if (sysTokens + promptTokens + maxTokens + 256 > window) {
    const availablePromptTokens = Math.max(512, window - maxTokens - sysTokens - 256);
    throw Object.assign(Error('选定模型上下文不足，请缩短输入。'), { code: 'ERR_CONTEXT_OVERFLOW', availablePromptTokens });
  }
  const reasoningEffort = pickLowestReasoningEffort(info);
  const runOnce = async () => {
    const attemptController = new AbortController();
    const attemptSignal = signal ? AbortSignal.any([signal, attemptController.signal]) : attemptController.signal;
    const output = new Map();
    let finished = false, sawText = false;
    let totalTimer, idleTimer, abortReject, onAttemptAbort;
    const abortPromise = new Promise((_, reject) => { abortReject = reject; });
    onAttemptAbort = () => abortReject(attemptSignal.reason ?? Error('纪要模型响应超时。'));
    if (attemptSignal.aborted) onAttemptAbort();
    else attemptSignal.addEventListener('abort', onAttemptAbort, { once: true });
    const resetIdle = (ms) => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => attemptController.abort(Object.assign(Error('纪要模型响应超时。'), { code: 'ERR_LLM_TIMEOUT', retryable: !sawText })), ms);
    };
    totalTimer = setTimeout(() => attemptController.abort(Object.assign(Error('纪要生成总耗时超限。'), { code: 'ERR_LLM_TIMEOUT', retryable: !sawText })), totalMs);
    resetIdle(firstTokenMs);
    let iter;
    try {
      const req = {
        ...route,
        system,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
        purpose: 'meeting-summary',
        maxTokens,
        signal: attemptSignal,
        ...(reasoningEffort ? { reasoningEffort } : {}),
      };
      iter = llm.stream(req)[Symbol.asyncIterator]();
      while (true) {
        const step = await Promise.race([iter.next(), abortPromise]);
        if (step.done) break;
        const chunk = step.value;
        attemptSignal.throwIfAborted();
        resetIdle(idleMs);
        if (chunk.type === 'tool-call-delta' || (chunk.type === 'block-start' && chunk.block?.type === 'tool-call') || (chunk.type === 'block-end' && chunk.block?.type === 'tool-call')) {
          throw Object.assign(Error('拒绝纪要模型工具调用。'), { code: 'ERR_LLM_TOOL_CALL', retryable: false });
        }
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          if (chunk.text.length > 0) sawText = true;
          output.set(chunk.index ?? 0, (output.get(chunk.index ?? 0) ?? '') + chunk.text);
        }
        if (chunk.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string' && chunk.block.text.length > 0) {
          sawText = true;
          output.set(chunk.index ?? 0, chunk.block.text);
        }
        if (chunk.type === 'finish') {
          const { kind, failure } = chunk.reason ?? {};
          if (kind !== 'stop' || failure) {
            const mapped = mapLlmFailure(failure?.code ?? kind, kind);
            throw Object.assign(Error(mapped.message), { code: mapped.code, retryable: mapped.retryable && !sawText });
          }
          finished = true;
        }
      }
      const text = [...output.entries()].sort(([a], [b]) => a - b).map(([, v]) => v).join('').trim();
      if (!finished || !text) {
        throw Object.assign(Error('纪要模型未返回完整文本。'), { code: 'ERR_LLM_EMPTY', retryable: !sawText });
      }
      return text;
    } catch (err) {
      if (attemptSignal.aborted && !signal?.aborted && attemptController.signal.reason) {
        const reason = attemptController.signal.reason;
        if (typeof reason === 'object' && reason !== null && sawText) reason.retryable = false;
        throw reason;
      }
      throw err;
    } finally {
      clearTimeout(totalTimer);
      clearTimeout(idleTimer);
      attemptSignal.removeEventListener('abort', onAttemptAbort);
      try { void iter?.return?.().catch?.(() => {}); } catch {}
    }
  };
  try {
    return await runOnce();
  } catch (err) {
    if (!signal?.aborted && err?.retryable) {
      await new Promise((r) => setTimeout(r, 600));
      signal?.throwIfAborted?.();
      return await runOnce();
    }
    throw err;
  }
}
