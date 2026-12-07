import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { generateMinutes, listEngineOptions, transcribeTracks } from '../plugins/meeting-workspace/host-engine.js';

const signal = new AbortController().signal;
const local = { id: 'local', location: 'host-local', name: 'Local ASR', languages: ['auto'] };
const cloud = { id: 'cloud', location: 'cloud', name: 'Cloud ASR', languages: ['auto'] };
const options = { asrProvider: 'local' };
const noSave = async () => {};

async function temp(t) {
  const root = await mkdtemp(join(tmpdir(), 'meeting-engine-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function chunk(name, data, size = data.length) {
  const header = Buffer.alloc(8);
  header.write(name); header.writeUInt32LE(size, 4);
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
}

function wav(pcm, { rate = 16000, channels = 1, extensibleFloat = false, size = pcm.length } = {}) {
  const fmt = Buffer.alloc(extensibleFloat ? 40 : 16), bits = extensibleFloat ? 32 : 16;
  fmt.writeUInt16LE(extensibleFloat ? 0xfffe : 1, 0);
  fmt.writeUInt16LE(channels, 2); fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * channels * bits / 8, 8); fmt.writeUInt16LE(channels * bits / 8, 12);
  fmt.writeUInt16LE(bits, 14);
  if (extensibleFloat) {
    fmt.writeUInt16LE(22, 16); fmt.writeUInt16LE(bits, 18);
    Buffer.from('0300000000001000800000aa00389b71', 'hex').copy(fmt, 24);
  }
  const body = Buffer.concat([Buffer.from('WAVE'), chunk('JUNK', Buffer.from([1])), chunk('fmt ', fmt), chunk('data', pcm, size)]);
  const header = Buffer.from('RIFF\0\0\0\0');
  header.writeUInt32LE(body.length + size - pcm.length, 4);
  return Buffer.concat([header, body]);
}

function asr({ transcribe = async () => ({ text: '识别结果。' }), resolveInfo } = {}) {
  const calls = [], providers = [local, cloud];
  const speechToText = {
    listProviders: () => providers,
    snapshot: () => ({ providers }),
    resolve(req) {
      calls.push(['resolve', req]);
      return { provider: { info: resolveInfo ?? providers.find(p => p.id === req.providerId) }, ...req };
    },
    transcribe(spec, signal) {
      calls.push(['transcribe', spec]);
      return transcribe(spec, signal);
    },
  };
  return { ctx: { get: n => n === 'speechToText' ? speechToText : undefined }, calls };
}

function assert16k(wave, samples) {
  assert.equal(wave.toString('ascii', 0, 12).slice(0, 4), 'RIFF');
  assert.equal(wave.readUInt16LE(22), 1);
  assert.equal(wave.readUInt32LE(24), 16000);
  assert.equal(wave.readUInt16LE(34), 16);
  assert.equal(wave.length, 44 + samples * 2);
  return wave.subarray(44);
}

test('long RIFF resumes after persisted chunk, including silence, through the hour marker', async t => {
  const path = join(await temp(t), 'long.wav');
  const frames = 3600 * 16000 + 15;
  const header = wav(Buffer.alloc(0), { size: frames * 2 });
  const file = await open(path, 'wx+');
  try { await file.writeFile(header); await file.truncate(header.length + frames * 2); }
  finally { await file.close(); }
  let checkpoint, count = 0;
  const failed = asr({ async transcribe() {
    if (++count === 3) throw Error('transient failure');
    return { text: count === 1 ? '首段。' : '' };
  } });
  const input = { tracks: [{ id: 'one', path }], settings: options, saveCheckpoint: async cp => { checkpoint = JSON.parse(JSON.stringify(cp)); } };
  await assert.rejects(transcribeTracks(failed.ctx, input, signal), /transient failure/);
  assert.equal(checkpoint.next, 2);
  count = 0;
  const resumed = asr({ async transcribe(spec) {
    count++;
    const last = count === 359;
    assert16k(spec.audio, last ? 15 : 160000);
    return { text: last ? '末段。' : count === 1 ? '续传。' : '' };
  } });
  assert.equal(await transcribeTracks(resumed.ctx, { ...input, checkpoint }, signal), '[00:00] 首段。\n[00:20] 续传。\n[1:00:00] 末段。');
  assert.equal(count, 359);
  const complete = asr();
  await transcribeTracks(complete.ctx, { ...input, checkpoint }, signal);
  assert.equal(complete.calls.length, 0);
  await assert.rejects(transcribeTracks(complete.ctx, { ...input, checkpoint, tracks: [{ id: 'changed', path }] }, signal), /检查点不匹配/);
});

test('mixes down 48 kHz extensible float stereo and raw PCM on the aligned timeline without modifying inputs', async t => {
  const root = await temp(t), first = join(root, 'system.wav'), second = join(root, 'mic.pcm');
  const float = Buffer.alloc(48000 * 8);
  for (let i = 0; i < 48000; i++) { float.writeFloatLE(.25, i * 8); float.writeFloatLE(.75, i * 8 + 4); }
  const original = wav(float, { rate: 48000, channels: 2, extensibleFloat: true });
  const raw = Buffer.alloc(16000 * 2);
  for (let i = 0; i < 16000; i++) raw.writeInt16LE(-16384, i * 2);
  await writeFile(first, original); await writeFile(second, raw);
  const tracks = [{ id: 'system', path: first }, { id: 'mic', path: second, offsetMs: 500, sampleRate: 16000, channels: 1, bitsPerSample: 16, encoding: 'pcm' }];
  const mixed = asr({ async transcribe(spec) {
    const samples = assert16k(spec.audio, 24000);
    for (const [i, val] of [[0, 16384], [7999, 16384], [8000, 0], [15999, 0], [16000, -16384], [23999, -16384]]) {
      assert.equal(samples.readInt16LE(i * 2), val);
    }
    return { text: '混合音轨。' };
  } });
  assert.equal(await transcribeTracks(mixed.ctx, { tracks, settings: { ...options, mixTracks: true }, saveCheckpoint: noSave }, signal), '[00:00] 混合音轨。');
  const separate = asr();
  assert.equal(await transcribeTracks(separate.ctx, { tracks, settings: options, saveCheckpoint: noSave }, signal), '[00:00] 音轨1：识别结果。\n[00:00] 音轨2：识别结果。');
  assert.deepEqual(await readFile(first), original);
  assert.deepEqual(await readFile(second), raw);
});

test('blocks cloud or resolver mismatch before ASR dispatch and pins opted-in cloud', async t => {
  const path = join(await temp(t), 'input.wav');
  await writeFile(path, wav(Buffer.alloc(20)));
  const input = { tracks: [{ id: 'one', path }], saveCheckpoint: noSave };
  const direct = asr();
  await assert.rejects(transcribeTracks(direct.ctx, { ...input, settings: { asrProvider: 'cloud', allowAudioUpload: 'true' } }, signal), /未明确允许上传/);
  assert.deepEqual(direct.calls, []);
  const redirected = asr({ resolveInfo: cloud });
  await assert.rejects(transcribeTracks(redirected.ctx, { ...input, settings: { ...options, allowAudioUpload: true } }, signal), /选定的 ASR 提供方不可用/);
  assert.deepEqual(redirected.calls.map(([name]) => name), ['resolve']);
  await transcribeTracks(direct.ctx, { ...input, settings: { asrProvider: 'cloud', allowAudioUpload: true } }, signal);
  assert.deepEqual(direct.calls.map(([name, arg]) => [name, arg.providerId]), [['resolve', 'cloud'], ['transcribe', 'cloud']]);
});

test('checkpoints never advance when the caller aborts inference', async t => {
  const path = join(await temp(t), 'input.wav');
  await writeFile(path, wav(Buffer.alloc(20)));
  const stop = new AbortController();
  const fixture = asr({ async transcribe() { stop.abort(Error('cancelled')); return { text: 'not committed' }; } });
  await assert.rejects(transcribeTracks(fixture.ctx, { tracks: [{ id: 'one', path }], settings: options, saveCheckpoint: async () => assert.fail() }, stop.signal), /cancelled/);
});

test('catalog and summary use explicit DSH routes without exposing adapter metadata', async () => {
  const calls = [], selection = { summaryProvider: 'provider', summaryModel: 'model', allowTranscriptUpload: true };
  const services = {
    speechToText: { listProviders: () => [{ ...local, unrelated: 'private' }] },
    llm: {
      listProviders: () => [{ id: 'provider', name: 'Provider' }],
      listModels: async () => [{ id: 'model', name: 'Model', unrelated: 'private' }],
      async resolveModelInfo(provider, model) { calls.push(['resolve', provider, model]); return {}; },
      async *stream({ provider, model, messages }) {
        calls.push(['stream', provider, model, messages[0].content[0].text]);
        yield { type: 'text-delta', index: 0, text: '{}' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
  };
  const ctx = { get: name => { assert.notEqual(name, 'agentDefaultModel'); return services[name]; } };
  assert.deepEqual(await listEngineOptions(ctx), {
    asrProviders: [{ id: 'local', label: 'Local ASR', location: 'host-local' }],
    models: [{ provider: 'provider', model: 'model', label: 'Model' }],
  });
  const args = { system: 'fixture', prompt: 'synthetic transcript' };
  await assert.rejects(generateMinutes(ctx, args, signal), /未明确允许上传/);
  await assert.rejects(generateMinutes(ctx, args, signal, { allowTranscriptUpload: true }), /固定纪要模型/);
  assert.deepEqual(calls, []);
  assert.equal(await generateMinutes(ctx, args, signal, selection), '{}');
  assert.deepEqual(calls, [['resolve', 'provider', 'model'], ['stream', 'provider', 'model', args.prompt]]);
});

test('decodes local MP3 and MP4 with ffmpeg when installed', async t => {
  if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status !== 0) return t.skip('ffmpeg not installed');
  const root = await temp(t);
  for (const [ext, codec] of [['mp3', 'libmp3lame'], ['mp4', 'aac']]) {
    const path = join(root, 'fixture.' + ext);
    const result = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=0.25', '-c:a', codec, path], { stdio: 'inherit' });
    assert.equal(result.status, 0);
    const original = await readFile(path);
    const fixture = asr({ async transcribe(spec) {
      assert.ok(spec.audio.length > 6000 && spec.audio.length < 12000);
      assert16k(spec.audio, (spec.audio.length - 44) / 2);
      return { text: '压缩音频。' };
    } });
    assert.equal(await transcribeTracks(fixture.ctx, { tracks: [{ id: 'one', path }], settings: options, saveCheckpoint: noSave }, signal), '[00:00] 压缩音频。');
    assert.deepEqual(await readFile(path), original);
  }
});

test('external-api ASR validates config, rejects HTML/non-2xx/missing-text without advancing checkpoint, and binds key to normalized URL+model', async t => {
  const root = await temp(t);
  const wavPath = join(root, 'mic.wav');
  const pcm = Buffer.alloc(16000 * 2);
  const waveHeader = Buffer.alloc(44);
  waveHeader.write('RIFF', 0); waveHeader.writeUInt32LE(36 + pcm.length, 4);
  waveHeader.write('WAVE', 8); waveHeader.write('fmt ', 12); waveHeader.writeUInt32LE(16, 16);
  waveHeader.writeUInt16LE(1, 20); waveHeader.writeUInt16LE(1, 22); waveHeader.writeUInt32LE(16000, 24);
  waveHeader.writeUInt32LE(32000, 28); waveHeader.writeUInt16LE(2, 32); waveHeader.writeUInt16LE(16, 34);
  waveHeader.write('data', 36); waveHeader.writeUInt32LE(pcm.length, 40);
  await writeFile(wavPath, Buffer.concat([waveHeader, pcm]));

  const baseSettings = {
    asrProvider: 'external-api',
    allowAudioUpload: true,
    externalAsrBaseUrl: 'https://asr.example.test/v1/',
    externalAsrApiKey: 'sk-test-123',
    externalAsrModel: 'whisper-1',
  };

  await assert.rejects(
    transcribeTracks({}, { tracks: [{ id: 'mic', path: wavPath }], settings: { ...baseSettings, externalAsrBaseUrl: 'https://' }, saveCheckpoint: noSave }, signal),
    /Base URL/
  );
  await assert.rejects(
    transcribeTracks({}, { tracks: [{ id: 'mic', path: wavPath }], settings: { ...baseSettings, allowAudioUpload: false }, saveCheckpoint: noSave }, signal),
    /音频外发/
  );

  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  const calls = [];
  let mode = 'html-200';
  globalThis.fetch = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization, body: init.body });
    if (mode === 'html-200') return new Response('<html>login</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    if (mode === 'missing-text') return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'Application/JSON' } });
    if (mode === 'http-500') return new Response('upstream err', { status: 500 });
    return new Response(JSON.stringify({ text: '外部识别通过' }), { status: 200, headers: { 'Content-Type': 'Application/JSON' } });
  };

  let saved = null;
  await assert.rejects(
    transcribeTracks({}, { tracks: [{ id: 'mic', path: wavPath }], settings: baseSettings, saveCheckpoint: async cp => { saved = cp; } }, signal),
    /HTML/
  );
  assert.equal(saved, null);

  mode = 'missing-text';
  await assert.rejects(
    transcribeTracks({}, { tracks: [{ id: 'mic', path: wavPath }], settings: baseSettings, saveCheckpoint: async cp => { saved = cp; } }, signal),
    /text/
  );
  assert.equal(saved, null);

  mode = 'http-500';
  await assert.rejects(
    transcribeTracks({}, { tracks: [{ id: 'mic', path: wavPath }], settings: baseSettings, saveCheckpoint: async cp => { saved = cp; } }, signal),
    /HTTP 500/
  );
  assert.equal(saved, null);

  mode = 'ok';
  const out = await transcribeTracks({}, {
    tracks: [{ id: 'mic', path: wavPath }],
    settings: { ...baseSettings, externalAsrBaseUrl: '  https://asr.example.test/v1  ' },
    saveCheckpoint: async cp => { saved = cp; },
  }, signal);
  assert.match(out, /\[00:00\] 外部识别通过/);
  assert.equal(calls.at(-1).url, 'https://asr.example.test/v1/audio/transcriptions');
  assert.equal(calls.at(-1).auth, 'Bearer sk-test-123');
  assert.equal(saved.next, 1);

  await assert.rejects(
    transcribeTracks({}, {
      tracks: [{ id: 'mic', path: wavPath }],
      settings: { ...baseSettings, externalAsrModel: 'whisper-large-v3' },
      checkpoint: saved,
      saveCheckpoint: noSave,
    }, signal),
    /检查点不匹配/
  );
});

test('external-api chat-audio protocol (Bailian qwen3-asr-flash), testExternalAsr probe, and secret scrubbing', async t => {
  const { transcribeTracks, testExternalAsr, resolveExternalAsrProtocol } = await import('../plugins/meeting-workspace/host-engine.js');
  const dir = await mkdtemp(join(tmpdir(), 'mw-ext-chat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const wavPath = join(dir, 'mic.wav');
  await writeFile(wavPath, wav(Buffer.alloc(32000)));
  const signal = new AbortController().signal;

  assert.equal(resolveExternalAsrProtocol('https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen3-asr-flash', 'auto'), 'openai-chat-audio');
  assert.equal(resolveExternalAsrProtocol('https://api.openai.com/v1', 'whisper-1', 'auto'), 'openai-transcriptions');
  assert.throws(() => resolveExternalAsrProtocol('https://api.openai.com/v1', 'whisper-1', 'bogus-proto'), /不支持/);

  const calls = [];
  let mode = 'chat-ok';
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), auth: init?.headers?.Authorization, body: init?.body, ct: init?.headers?.['Content-Type'] });
    if (mode === 'html') return new Response('<html>bad gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    if (mode === 'missing-choices') return Response.json({ id: 'x' }, { status: 200 });
    if (mode === 'http-401') return new Response('invalid auth Bearer sk-secret-99999999 at https://leak.internal/v1', { status: 401 });
    if (mode === 'silent') return Response.json({ choices: [{ message: { content: '' } }] }, { status: 200 });
    if (mode === 'parts') return Response.json({ choices: [{ message: { content: [{ type: 'text', text: '分段' }, { type: 'text', text: '识别' }] } }] }, { status: 200 });
    return Response.json({ choices: [{ message: { content: '百炼识别成功' } }] }, { status: 200 });
  };
  t.after(() => { globalThis.fetch = origFetch; });

  const bailianSettings = {
    asrProvider: 'external-api',
    allowAudioUpload: true,
    externalAsrBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    externalAsrApiKey: 'sk-secret-99999999',
    externalAsrModel: 'qwen3-asr-flash',
    externalAsrProtocol: 'auto',
  };

  let saved = null;
  const out = await transcribeTracks({}, { tracks: [{ id: 'mic', path: wavPath }], settings: bailianSettings, saveCheckpoint: async cp => { saved = cp; } }, signal);
  assert.match(out, /\[00:00\] 百炼识别成功/);
  assert.equal(calls.at(-1).url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(calls.at(-1).ct, 'application/json');
  const parsedBody = JSON.parse(calls.at(-1).body);
  assert.equal(parsedBody.model, 'qwen3-asr-flash');
  assert.match(parsedBody.messages[0].content[0].input_audio.data, /^data:audio\/wav;base64,/);
  assert.equal(saved.total, 1);

  mode = 'parts';
  const outParts = await transcribeTracks({}, { tracks: [{ id: 'mic', path: wavPath }], settings: bailianSettings, saveCheckpoint: async () => {} }, signal);
  assert.match(outParts, /分段识别/);

  // Changing protocol invalidates checkpoint
  await assert.rejects(
    transcribeTracks({}, { tracks: [{ id: 'mic', path: wavPath }], settings: { ...bailianSettings, externalAsrProtocol: 'openai-transcriptions' }, checkpoint: saved, saveCheckpoint: noSave }, signal),
    /检查点不匹配/
  );

  // Fail closed on HTML / missing choices / 401 with key scrubbing
  mode = 'html';
  let badSave = false;
  await assert.rejects(transcribeTracks({}, { tracks: [{ id: 'mic', path: wavPath }], settings: bailianSettings, saveCheckpoint: async () => { badSave = true; } }, signal), /HTML/);
  assert.equal(badSave, false);

  mode = 'missing-choices';
  await assert.rejects(transcribeTracks({}, { tracks: [{ id: 'mic', path: wavPath }], settings: bailianSettings, saveCheckpoint: async () => { badSave = true; } }, signal), /choices/);
  assert.equal(badSave, false);

  mode = 'http-401';
  const err401 = await testExternalAsr(bailianSettings, signal).catch(e => e);
  assert.match(err401.message, /HTTP 401/);
  assert.doesNotMatch(err401.message, /sk-secret-99999999/);
  assert.doesNotMatch(err401.message, /leak\.internal/);

  // Silent 0.25s probe succeeds
  mode = 'silent';
  const probe = await testExternalAsr({ ...bailianSettings, externalAsrBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions' }, signal);
  assert.equal(probe.ok, true);
  assert.equal(probe.protocol, 'openai-chat-audio');
  assert.equal(calls.at(-1).url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
});
