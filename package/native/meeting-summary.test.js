import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listEngineOptions, generateMinutes, estimateTokens } from '../host-engine.js';
import { buildWorkflow } from '../workflow.js';
import { createMeetingService } from '../service.js';
import { openStore } from '../store.js';

test('listEngineOptions isolates failing providers and labels models with provider name', async () => {
  const ctx = {
    get(name) {
      if (name === 'speechToText') return { listProviders: () => [{ id: 'sensevoice-local', name: 'SenseVoice', location: 'host-local' }] };
      if (name === 'llm') {
        return {
          listProviders: () => [
            { id: 'sub-a', name: 'Sub A' },
            { id: 'bad-p', name: 'Bad Provider' },
            { id: 'sub-b', name: 'Sub B' },
          ],
          listModels: async (id) => {
            if (id === 'bad-p') throw new Error('AUTH_EXPIRED');
            return [{ id: 'claude-sonnet', name: 'Claude Sonnet' }];
          },
        };
      }
      return null;
    },
  };
  const opts = await listEngineOptions(ctx);
  assert.equal(opts.models.length, 2);
  assert.equal(opts.models[0].label, '[Sub A] Claude Sonnet');
  assert.equal(opts.models[1].label, '[Sub B] Claude Sonnet');
  assert.equal(opts.providerErrors.length, 1);
  assert.equal(opts.providerErrors[0].provider, 'bad-p');
});

test('generateMinutes estimates tokens for 2000-char Chinese transcript on 16K window, omits tools, and handles block-end without block', async () => {
  let capturedReq = null;
  const ctx = {
    get(name) {
      if (name !== 'llm') return null;
      return {
        resolveModelInfo: async () => ({
          context: { contextWindow: 16384 },
          defaultMaxTokens: 8192,
          reasoning: { efforts: ['low', 'high'], defaultEffort: 'high' },
        }),
        async *stream(req) {
          capturedReq = req;
          yield { type: 'text-delta', index: 0, text: '{"title":' };
          yield { type: 'block-end', index: 0, blockType: 'text' };
          yield { type: 'text-delta', index: 1, text: '"周会"}' };
          yield { type: 'block-end', index: 1, block: { type: 'text', text: '' } };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  };
  const chinesePrompt = '[00:01] ' + '讨论下周发布计划和接口对齐。'.repeat(140);
  assert.ok(estimateTokens(chinesePrompt) < 6000);
  const out = await generateMinutes(ctx, { system: '系统提示', prompt: chinesePrompt }, new AbortController().signal, {
    allowTranscriptUpload: true,
    summaryProvider: 'sub-a',
    summaryModel: 'third-party-model',
  });
  assert.equal(out, '{"title":"周会"}');
  assert.equal(Object.hasOwn(capturedReq, 'tools'), false);
  assert.equal(capturedReq.reasoningEffort, 'low');
});

test('generateMinutes maps auth/quota failures and enforces stage timeouts', async () => {
  const ctxAuth = {
    get: () => ({
      resolveModelInfo: async () => ({ context: { contextWindow: 32768 } }),
      async *stream() {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'ACCOUNT_QUOTA' } } };
      },
    }),
  };
  await assert.rejects(
    () => generateMinutes(ctxAuth, { system: 's', prompt: 'p' }, new AbortController().signal, {
      allowTranscriptUpload: true, summaryProvider: 'p', summaryModel: 'm',
    }),
    (err) => err.code === 'ERR_LLM_QUOTA' && err.message.includes('额度不足')
  );

  const ctxHung = {
    get: () => ({
      resolveModelInfo: async () => new Promise(() => {}),
    }),
  };
  await assert.rejects(
    () => generateMinutes(ctxHung, { system: 's', prompt: 'p' }, new AbortController().signal, {
      allowTranscriptUpload: true, summaryProvider: 'p', summaryModel: 'm',
    }, { resolveMs: 40 }),
    (err) => err.code === 'ERR_LLM_TIMEOUT'
  );
});

test('buildWorkflow strips think/prose, tolerates in-window timestamps, degrades bad decision, and merges balanced summaries', async () => {
  const transcript = '[00:01] 张三：今天确认下周五发布 v2。\n[00:30] 李四：我负责接口联调，最晚2026-12-20完成。';
  const res = await buildWorkflow({
    meetingId: 'm1',
    transcript,
    templatePrompt: '重点关注上线时间',
    keyPeople: [{ name: '李四', role: '后端' }],
    generate: async ({ prompt }) => {
      assert.ok(prompt.includes('重点关注上线时间'));
      assert.ok(prompt.includes('李四（后端）'));
      return '<think>reasoning...</think>\n以下是整理好的纪要：\n```json\n' + JSON.stringify({
        title: 'v2 发布对齐',
        date: '待确认',
        scene_type: 'meeting-project-sync',
        secondary_scenes: [],
        executive_summary: ['00:01 确认下周五发布 v2'],
        decisions: [
          { statement: '下周五发布 v2', status: '已确认', evidence_timestamp: '[00:05]', evidence_quote: '今天确认下周五发布 v2。' },
          { statement: '幻觉决策', status: '已确认', evidence_timestamp: '00:01', evidence_quote: '原文根本没有这句话' },
        ],
        action_items: [
          { task: '接口联调', owner: '李四', due_date: '2026-12-20', evidence_timestamp: '00:30', evidence_quote: '我负责接口联调，最晚2026-12-20完成。' },
        ],
        open_questions: [{ question: '是否灰度？', evidence_timestamp: '99:99', evidence_quote: '不存在' }],
      }) + '\n```\n请查收。';
    },
  });
  assert.equal(res.artifact.decisions.length, 1);
  assert.equal(res.artifact.decisions[0].statement, '下周五发布 v2');
  assert.equal(res.artifact.action_items.length, 1);
  assert.ok(res.artifact.open_questions.some((q) => q.question === '幻觉决策' && q.context.includes('决策证据待核')));
  assert.ok(res.artifact.open_questions.some((q) => q.question === '是否灰度？' && !q.evidence_timestamp));
});

test('buildWorkflow enforces user_note timestamp+quote on same note and balances multi-chunk summaries', async () => {
  await assert.rejects(
    () => buildWorkflow({
      meetingId: 'm2',
      transcript: '[00:01] 甲：开始讨论。',
      notes: [{ id: 'n1', ts: '00:01', text: '开始讨论' }],
      generate: async () => JSON.stringify({
        title: '测试',
        date: '待确认',
        scene_type: 'meeting-minutes',
        secondary_scenes: [],
        executive_summary: ['00:01 开始讨论'],
        decisions: [{ statement: '确认', status: '已确认', evidence_source: 'user_note', evidence_timestamp: '会后', evidence_quote: '开始讨论' }],
        action_items: [],
        open_questions: [],
      }),
    }).then((r) => {
      assert.equal(r.artifact.decisions.length, 0);
      assert.ok(r.artifact.open_questions.some((q) => q.question === '确认'));
      return Promise.reject(Object.assign(new Error('degraded'), { degraded: true }));
    }),
    (e) => e.degraded === true
  );

  let segIdx = 0;
  const longTranscript = Array.from({ length: 4 }, (_, i) => `[0${i}:00] ` + ('讨论第' + i + '段核心议题。').repeat(400)).join('\n');
  const multi = await buildWorkflow({
    meetingId: 'm3',
    transcript: longTranscript,
    generate: async () => {
      const idx = segIdx++;
      return JSON.stringify({
        title: '长会',
        date: '待确认',
        scene_type: 'meeting-minutes',
        secondary_scenes: [],
        executive_summary: [`seg${idx}-1`, `seg${idx}-2`, `seg${idx}-3`],
        decisions: [],
        action_items: [],
        open_questions: [],
      });
    },
  });
  assert.ok(multi.artifact.executive_summary.includes('seg0-1'), JSON.stringify(multi.artifact.executive_summary));
  assert.ok(multi.artifact.executive_summary.includes('seg1-1'), JSON.stringify(multi.artifact.executive_summary));
  assert.ok(multi.artifact.executive_summary.includes('seg2-1'), JSON.stringify(multi.artifact.executive_summary));
});

test('service marks transcribed meeting without summary model as ready instead of failed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mw-sum-'));
  const ctrl = new AbortController();
  try {
    const st = openStore(dir);
    await st.ensure();
    const mid = randomUUID();
    await st.create({ id: mid, title: '测试会议', createdAt: new Date().toISOString(), status: 'failed', version: 0, notes: [], transcript: '[00:01] 大家好。' });
    const svc = createMeetingService(
      { get: () => null },
      dir,
      ctrl.signal,
      { transcribe: async () => '[00:01] 大家好。' },
    );
    await svc.dispatch('retry', { id: mid });
    await new Promise((r) => setTimeout(r, 80));
    const detail = await svc.dispatch('get', { id: mid });
    assert.equal(detail.status, 'ready');
    assert.equal(detail.error, '');
    assert.equal(detail.summaryPendingReason, 'upload_disabled');
  } finally {
    ctrl.abort();
    await new Promise((r) => setTimeout(r, 20));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generateMinutes rejects promptly when stream iterator ignores AbortSignal', async () => {
  const ctx = {
    get: () => ({
      resolveModelInfo: async () => ({ context: { contextWindow: 32768 } }),
      stream: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise(() => {}),
        }),
      }),
    }),
  };
  const started = Date.now();
  await assert.rejects(
    () => generateMinutes(ctx, { system: 's', prompt: 'p' }, new AbortController().signal, {
      allowTranscriptUpload: true, summaryProvider: 'p', summaryModel: 'm',
    }, { firstTokenMs: 30, totalMs: 50 }),
    (err) => err.code === 'ERR_LLM_TIMEOUT'
  );
  assert.ok(Date.now() - started < 1000);
});

test('buildWorkflow blocks out-of-bounds timestamps, model-labelled tentative decisions, and bad evidence leaking into executive_summary', async () => {
  const res = await buildWorkflow({
    meetingId: 'm-rfact',
    transcript: '[00:01] 甲：建议发布，仍在讨论。',
    generate: async () => JSON.stringify({
      title: '讨论',
      date: '待确认',
      scene_type: 'meeting-minutes',
      secondary_scenes: [],
      executive_summary: [],
      decisions: [
        { statement: '决定发布', status: '已确认', evidence_timestamp: '98:00', evidence_quote: '建议发布' },
        { statement: '确定发布', status: '提议', evidence_timestamp: '00:01', evidence_quote: '建议发布' },
        { statement: '正式立项', status: '未确认', evidence_timestamp: '00:01', evidence_quote: '甲：建议发布，仍在讨论。' },
      ],
      action_items: [
        { task: '同步进展', owner: '待确认', due_date: '待确认', evidence_timestamp: '00:01', evidence_quote: '仍在讨论' },
      ],
      open_questions: [],
    }),
  }).catch((e) => e);
  // Since all decisions degraded and executive_summary was empty, it either has no fabricated summary or fails schema cleanly.
  if (res instanceof Error) {
    assert.equal(res.code, 'ERR_SCHEMA_VIOLATION');
  } else {
    assert.equal(res.artifact.decisions.length, 0);
    assert.ok(!res.artifact.executive_summary.includes('决定发布'));
  }
});

test('buildWorkflow does not skip segments when adaptive chunk shrink changes chunk size before retry', async () => {
  const longTranscript = Array.from({ length: 8 }, (_, i) => `[0${i}:00] ` + ('议题' + i + '内容。').repeat(360)).join('\n');
  let savedCp = null;
  let calls = 0;
  await assert.rejects(
    () => buildWorkflow({
      meetingId: 'm-shrink',
      transcript: longTranscript,
      saveCheckpoint: async (cp) => { savedCp = cp; },
      generate: async ({ prompt }) => {
        calls++;
        if (calls === 1) throw Object.assign(new Error('overflow'), { code: 'ERR_CONTEXT_OVERFLOW' });
        if (calls === 4) throw new Error('rate limit');
        return JSON.stringify({
          title: '长会',
          date: '待确认',
          scene_type: 'meeting-minutes',
          secondary_scenes: [],
          executive_summary: ['摘要-' + calls],
          decisions: [],
          action_items: [],
          open_questions: [],
        });
      },
    }),
    /rate limit/
  );
  assert.ok(savedCp && savedCp.version === 2);
  const seenPrompts = [];
  const res = await buildWorkflow({
    meetingId: 'm-shrink',
    transcript: longTranscript,
    checkpoint: savedCp,
    generate: async ({ prompt }) => {
      seenPrompts.push(prompt);
      return JSON.stringify({
        title: '长会',
        date: '待确认',
        scene_type: 'meeting-minutes',
        secondary_scenes: [],
        executive_summary: ['续跑摘要'],
        decisions: [],
        action_items: [],
        open_questions: [],
      });
    },
  });
  assert.ok(seenPrompts.some((p) => p.includes('[02:00]') || p.includes('[03:00]')));
  assert.ok(res.artifact.executive_summary.length >= 1);
});

test('service retranscribe invalidates stale artifact', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mw-retx-'));
  const ctrl = new AbortController();
  try {
    const st = openStore(dir);
    await st.ensure();
    const mid = randomUUID();
    await st.create({
      id: mid,
      title: '旧纪要会议',
      createdAt: new Date().toISOString(),
      status: 'ready',
      version: 1,
      notes: [],
      tracks: [{ id: 'mic', label: '麦', file: 'mic.wav' }],
      transcript: '[00:01] 旧转写。',
      artifact: { meeting_id: mid, title: '旧纪要', date: '待确认', scene_type: 'meeting-minutes', secondary_scenes: [], executive_summary: ['旧'], decisions: [], action_items: [], open_questions: [], ssot_rule_refs: [] },
    });
    const svc = createMeetingService({ get: () => null }, dir, ctrl.signal, { transcribe: async () => '[00:01] 新转写。' });
    await svc.dispatch('retry', { id: mid, retranscribe: true });
    await new Promise((r) => setTimeout(r, 80));
    const detail = await svc.dispatch('get', { id: mid });
    assert.equal(detail.status, 'ready');
    assert.equal(detail.transcript, '[00:01] 新转写。');
    assert.equal(detail.artifact, null);
  } finally {
    ctrl.abort();
    await new Promise((r) => setTimeout(r, 20));
    rmSync(dir, { recursive: true, force: true });
  }
});
