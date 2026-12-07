import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMeetingService } from '../plugins/meeting-workspace/service.js';

function createControlledRecorder() {
  let dir = '';
  let state = 'idle';
  let elapsed = 0;
  return {
    elapsedMs: () => elapsed,
    async start(targetDir) {
      dir = targetDir;
      state = 'recording';
      elapsed = 1200;
    },
    async pause() {
      state = 'paused';
    },
    async resume() {
      state = 'recording';
      elapsed += 800;
    },
    async stop() {
      state = 'stopped';
      elapsed += 1000;
      const mic = 'mic.wav';
      const sys = 'system.wav';
      await writeFile(join(dir, mic), Buffer.from('RIFF0000WAVEfmt '));
      await writeFile(join(dir, sys), Buffer.from('RIFF0000WAVEfmt '));
      return {
        status: 'stopped',
        elapsedMs: elapsed,
        tracks: [
          { id: 'mic', label: '麦克风', path: join(dir, mic) },
          { id: 'system', label: '系统声音', path: join(dir, sys) },
        ],
      };
    },
  };
}

test('controlled non-Windows recorder completes full recording -> note -> retry -> ready lifecycle', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mw-controlled-rec-'));
  const life = new AbortController();
  const service = createMeetingService({}, root, life.signal, {
    options: async () => ({
      asrProviders: [{ id: 'sensevoice-local', location: 'host-local' }],
      models: [{ provider: 'mock', model: 'mock-1', label: 'Mock Model' }],
    }),
    transcribe: async () => '[00:05] 张三：讨论受控录音流程。',
    generate: async () => JSON.stringify({
      title: '受控录音测试会议',
      date: '待确认',
      scene_type: 'meeting-minutes',
      secondary_scenes: [],
      executive_summary: ['00:05 讨论受控录音流程。'],
      decisions: [],
      action_items: [],
      open_questions: [],
    }),
    recover: async () => ({ tracks: [], elapsedMs: 0 }),
    recorder: createControlledRecorder(),
  });
  try {
    await service.dispatch('settings', {
      settings: { asrProvider: 'sensevoice-local', allowAudioUpload: false, allowTranscriptUpload: true, summaryProvider: 'mock', summaryModel: 'mock-1' },
    });
    const { id } = await service.dispatch('record', { action: 'start', confirmed: true });
    const { noteId } = await service.dispatch('note', { id, text: '会中手记：需要验证跨页浮球控制' });
    const tempNote = await service.dispatch('note', { id, text: '临时手记' });
    await service.dispatch('note', { id, noteId: tempNote.noteId, text: '' }); // delete empty note
    assert.equal((await service.dispatch('get', { id })).notes.length, 1);
    assert.equal((await service.dispatch('get', { id })).notes[0].id, noteId);
    await service.dispatch('record', { action: 'pause', id });
    assert.equal((await service.dispatch('get', { id })).status, 'paused');
    await service.dispatch('record', { action: 'resume', id });
    assert.equal((await service.dispatch('get', { id })).status, 'recording');
    await service.dispatch('record', { action: 'stop', id });

    for (let i = 0; i < 40; i++) {
      const detail = await service.dispatch('get', { id });
      if (detail.status === 'ready') {
        assert.equal(detail.artifact.user_notes[0].ts, '00:01');
        assert.equal(detail.artifact.user_notes[0].text, '会中手记：需要验证跨页浮球控制');
        return;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail('Meeting did not reach ready state');
  } finally {
    life.abort();
    await rm(root, { recursive: true, force: true });
  }
});

test('client.js aligns cross-page fixed overlay, in-app confirm modal, 3-state UI, and minimalist layout', async () => {
  const source = await readFile(new URL('../plugins/meeting-workspace/client.js', import.meta.url), 'utf8');
  assert.ok(!source.includes('window.confirm('), 'Blocking window.confirm must be replaced by in-app modal');
  assert.match(source, /aside\.mw-float\{position:fixed;[^}]*z-index:80;/, 'Floating overlay must use fixed positioning with z-index 80');
  assert.match(source, /if \(life === owner\) \{/, 'Overlay unmount must guard life ownership');
  assert.match(source, /className: 'mw-pad-float'/, 'App-wide draggable note-pad must be in RecordingOverlay');
  assert.match(source, /className: 'mw-orb-bubble'/, 'Async completion bubble must be present');
  assert.match(source, /根据最新手记更新纪要/, 'Notes tab must support syncing notes into minutes');
  assert.match(source, /关键人与术语表/, 'Settings must include 4 minimalist tabs');
  assert.ok(!source.includes('mw-review-card'), 'Heavy review card box should be replaced by minimal bar');
  assert.match(source, /className: 'mw-scrub-bar'/, 'Playback must render custom scrub bar');
  assert.match(source, /'aria-label': '播放原声',\s*className: 'mw-audio-hidden'/, 'Hidden audio must preserve aria-label for E2E');
  assert.match(source, /\.mw-audio-hidden\{position:absolute;width:1px;height:1px;opacity:0;/, 'Hidden audio must keep non-zero box for Playwright visibility');
  assert.match(source, /new ClipboardItem\(/, 'Rich-text HTML+Plain copy must use ClipboardItem');
  assert.match(source, /event\.altKey && \(event\.key === 'n' \|\| event\.key === 'N'\)/, 'Overlay must support Alt+N hotkey');
  assert.match(source, /'data-resize': dir/, 'Notepad must support 4-edge drag resize handles');
});
