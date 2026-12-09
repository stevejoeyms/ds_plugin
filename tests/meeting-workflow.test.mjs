import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWorkflow } from '../plugins/meeting-workspace/workflow.js';

const meetingId = 'workflow-test';
const transcript = '会议日期：2026-12-04\r\n[00:05] Speaker A: 确认沿用 cpp 引擎。\r\n' +
  '00:10 Speaker B: 由陈宁负责更新 brd，截止日期为2026-12-12。\r\n' +
  '[00:12] Speaker C: 还在评估页签调整，09:59 再聊。\r\n';
const model = () => ({
  title: 'brd 评审', date: '2026-12-04', scene_type: 'meeting-requirements-review',
  secondary_scenes: ['meeting-project-sync'], executive_summary: ['确认沿用 cpp 引擎（00:05）。'],
  decisions: [{ statement: '沿用 cpp 引擎', status: '已确认', evidence_timestamp: '00:05', evidence_quote: '确认沿用 cpp 引擎。' }],
  action_items: [{ task: '更新 brd', owner: '陈宁', due_date: '2026-12-12', evidence_timestamp: '00:10', evidence_quote: '由陈宁负责更新 brd，截止日期为2026-12-12。' }],
  open_questions: [{ question: '是否调整页签？', context: '尚在评估', evidence_timestamp: '00:12', evidence_quote: '还在评估页签调整' }],
});
const run = (value, text = transcript) => buildWorkflow({ transcript: text, meetingId, generate: async () => JSON.stringify(value) });

test('passes the original transcript to the generator and renders evidenced review drafts', async () => {
  let calls = 0;
  const result = await buildWorkflow({ transcript, meetingId, generate: async ({ system, prompt }) => {
    calls++;
    assert.ok(prompt.endsWith(transcript));
    assert.match(system, /R-FACT-01[\s\S]*R-FACT-05/);
    return '\x60\x60\x60json\n' + JSON.stringify({ ...model(), meeting_id: 'forged', user_speaker_map: { 'Speaker A': '无依据' } }) + '\n\x60\x60\x60';
  } });
  assert.equal(calls, 1);
  assert.equal(result.transcript, transcript);
  const { artifact, reuseMarkdown } = result;
  assert.equal(artifact.meeting_id, meetingId);
  assert.equal(artifact.date, '2026-12-04');
  assert.equal(artifact.title, 'BRD 评审');
  assert.deepEqual(artifact.secondary_scenes, ['meeting-project-sync']);
  assert.ok(!('user_speaker_map' in artifact));
  assert.equal(artifact.executive_summary[0], '确认沿用 C++ 引擎（00:05）。');
  assert.equal(artifact.decisions[0].evidence_quote, '确认沿用 cpp 引擎。');
  assert.equal(artifact.action_items[0].owner, '陈宁');
  assert.equal(artifact.action_items[0].due_date, '2026-12-12');
  assert.match(reuseMarkdown, /后续复用草稿｜待确认/);
  assert.match(reuseMarkdown, /UAT 草稿（待业务确认）/);
  assert.match(reuseMarkdown, /00:05；原文：「确认沿用 cpp 引擎。/);
  assert.match(reuseMarkdown, /## 待确认问题[\s\S]*是否调整页签/);
});

test('requires real line markers, correct range order, and a quote inside the span', async () => {
  for (const stamp of ['09:59', '00:05-00:06', '00:12-00:05', '00:10']) {
    const candidate = model();
    candidate.decisions[0].evidence_timestamp = stamp;
    await assert.rejects(run(candidate), { code: 'ERR_MISSING_EVIDENCE' });
  }
  const candidate = model();
  candidate.decisions[0].evidence_quote = '确认改用 Python。';
  await assert.rejects(run(candidate), { code: 'ERR_MISSING_EVIDENCE' });
  candidate.decisions[0].evidence_timestamp = '00:05-00:10';
  candidate.decisions[0].evidence_quote = '确认沿用 cpp 引擎。';
  assert.equal((await run(candidate)).artifact.decisions[0].evidence_timestamp, '00:05-00:10');
});

test('does not promote proposals or fill absent assignments or dates', async () => {
  const candidate = model();
  candidate.decisions[0].status = '建议';
  await assert.rejects(run(candidate), { code: 'ERR_SCHEMA_VIOLATION' });
  candidate.decisions[0] = { statement: '调整页签', status: '已确认',
    evidence_timestamp: '00:12', evidence_quote: '页签调整只是建议，今天不拍板。' };
  await assert.rejects(run(candidate, transcript.replace('还在评估页签调整，09:59 再聊。',
    '还在评估页签调整，09:59 再聊。页签调整只是建议，今天不拍板。')), { code: 'ERR_SCHEMA_VIOLATION' });
  candidate.decisions = [];
  candidate.date = '2026-12-12'; // Appears in transcript, but as a deadline, not the meeting date.
  candidate.action_items[0].owner = 'Speaker B';
  candidate.action_items[0].due_date = '2026-12-25';
  const { artifact } = await run(candidate);
  assert.equal(artifact.date, '待确认');
  assert.equal(artifact.action_items[0].owner, '待确认');
  assert.equal(artifact.action_items[0].due_date, '待确认');
  candidate.action_items[0] = { task: '跟进', owner: '陈宁', due_date: '2026-12-12',
    evidence_timestamp: '00:12', evidence_quote: '陈宁已参会，尽量在2026-12-12前提交。' };
  const tentative = await run(candidate, transcript.replace('还在评估页签调整，09:59 再聊。',
    '还在评估页签调整。陈宁已参会，尽量在2026-12-12前提交。'));
  assert.equal(tentative.artifact.action_items[0].owner, '待确认');
  assert.equal(tentative.artifact.action_items[0].due_date, '待确认');
});

test('allows an explicit review-only draft when the transcript has no time markers', async () => {
  const result = await run({ ...model(), scene_type: '', decisions: [], action_items: [], open_questions: [] }, '我们先讨论页签，不拍板。');
  assert.equal(result.artifact.scene_type, 'meeting-minutes');
  assert.deepEqual(result.artifact.decisions, []);
  assert.match(result.artifact.explicit_empty_reason, /ERR_NO_EXTRACTABLE_ITEMS.*未提供行首时标/);
  assert.match(result.reuseMarkdown, /会议类型待确认/);
  await assert.rejects(run(model(), '确认沿用 cpp 引擎。'), { code: 'ERR_MISSING_EVIDENCE' });
});

test('rejects invalid inputs before generation; never substitutes a pregenerated summary', async () => {
  const unreachable = async () => assert.fail('generate should not be called');
  for (const text of [' \r\n', null]) {
    await assert.rejects(buildWorkflow({ transcript: text, meetingId, generate: unreachable }), { code: 'ERR_EMPTY_TRANSCRIPT' });
  }
  for (const text of ['！？...', '[00:00] Speaker A: ...', ['不是文本']]) {
    await assert.rejects(buildWorkflow({ transcript: text, meetingId, generate: unreachable }), { code: 'ERR_INVALID_TRANSCRIPT' });
  }
  await assert.rejects(buildWorkflow({ transcript, meetingId, generate: async () => '不是 JSON' }), { code: 'ERR_SCHEMA_VIOLATION' });
  const upstream = new Error('model unavailable');
  await assert.rejects(buildWorkflow({ transcript, meetingId, generate: async () => { throw upstream; } }), (error) => error === upstream);
});

test('extracts long input in pieces, then combines the checked candidate outputs', async () => {
  const text = transcript + ('仍在讨论。\n').repeat(2500);
  const requests = [];
  const result = await buildWorkflow({ transcript: text, meetingId, generate: async ({ prompt }) => {
    requests.push(prompt);
    if (prompt.startsWith('合并')) {
      assert.match(prompt, /确认沿用 cpp 引擎。/);
      return JSON.stringify(model());
    }
    assert.ok(prompt.length < 4200);
    return JSON.stringify(prompt.includes('由陈宁') ? model() : { ...model(), decisions: [], action_items: [], open_questions: [] });
  } });
  assert.ok(requests.length >= 3);
  assert.ok(requests.every(prompt => !prompt.startsWith('合并')));
  assert.equal(result.transcript, text);
  assert.equal(result.artifact.decisions[0].evidence_timestamp, '00:05');
});

test('aligns user_notes ts schema, evidence_source user_note, and R-FACT-05 guards', async () => {
  const notes = [
    { id: 'n1', ts: '会后', text: '会后补充：由陈明负责确认上线窗口。' },
    { id: 'n2', atMs: 65000, text: '待确认：是否需要灰度回滚？' },
  ];
  const valid = await buildWorkflow({
    transcript,
    meetingId,
    notes,
    userSpeakerMap: { 'Speaker 1': '张工' },
    templateId: 'tpl-custom',
    templateName: '极简评审',
    templateSource: 'manual',
    generate: async ({ prompt }) => {
      assert.match(prompt, /独立会中手记（user_notes/);
      return JSON.stringify({
        ...model(),
        action_items: [{
          task: '确认上线窗口',
          owner: '陈明',
          due_date: '待确认',
          evidence_timestamp: '会后',
          evidence_quote: '由陈明负责确认上线窗口',
          evidence_source: 'user_note',
        }],
      });
    },
  });
  assert.equal(valid.artifact.user_notes[0].ts, '会后');
  assert.equal(valid.artifact.user_notes[1].ts, '01:05');
  assert.equal(valid.artifact.action_items[0].evidence_source, 'user_note');
  assert.equal(valid.artifact.action_items[0].owner, '陈明');
  assert.deepEqual(valid.artifact.user_speaker_map, { 'Speaker 1': '张工' });
  assert.equal(valid.artifact.template_id, 'tpl-custom');

  // Negative 1: user_note evidence without notes must fail
  await assert.rejects(buildWorkflow({
    transcript,
    meetingId,
    notes: [],
    generate: async () => JSON.stringify({
      ...model(),
      action_items: [{
        task: '确认上线窗口',
        owner: '陈明',
        due_date: '待确认',
        evidence_timestamp: '会后',
        evidence_quote: '由陈明负责确认上线窗口',
        evidence_source: 'user_note',
      }],
    }),
  }), { code: 'ERR_MISSING_EVIDENCE' });

  // Negative 2: uncertain/question user_note promoted to decisions must fail
  await assert.rejects(buildWorkflow({
    transcript,
    meetingId,
    notes,
    generate: async () => JSON.stringify({
      ...model(),
      decisions: [{
        statement: '需要灰度回滚',
        status: '已确认',
        evidence_timestamp: '01:05',
        evidence_quote: '是否需要灰度回滚？',
        evidence_source: 'user_note',
      }],
    }),
  }), { code: 'ERR_SCHEMA_VIOLATION' });
});

test('locates multi-line verbatim quotes across CRLF/LF in single-pass, progressive, and user_note paths', async () => {
  const lfQuote = '确认沿用 cpp 引擎。\n00:10 Speaker B: 由陈宁负责更新 brd，截止日期为2026-12-12。';
  const crlfQuote = lfQuote.replace(/\n/g, '\r\n');
  const noteText = '补充说明：\r\n由陈宁负责更新 brd';
  const baseNotes = [{ id: 'note-crlf', tsMs: 65000, text: noteText }];

  for (const quote of [lfQuote, crlfQuote]) {
    const result = await buildWorkflow({
      transcript,
      meetingId,
      notes: baseNotes,
      generate: async () => JSON.stringify({
        ...model(),
        decisions: [{ statement: '沿用 cpp 引擎', status: '已确认', evidence_timestamp: '00:05-00:10', evidence_quote: quote }],
        action_items: [{ task: '更新 brd', owner: '陈宁', deadline: '2026-12-12', status: '待办', evidence_timestamp: '01:05', evidence_quote: '补充说明：\n由陈宁负责更新 brd', evidence_source: 'user_note' }],
      }),
    });
    assert.equal(result.artifact.decisions[0].evidence_timestamp, '00:05-00:10');
    assert.equal(result.artifact.decisions[0].evidence_quote, quote);
    assert.equal(result.transcript, transcript);
  }

  // Progressive chunked path (> 4000 chars)
  const padBody = '补充讨论背景记录。'.repeat(25);
  const longTranscript = [
    transcript,
    ...Array.from({ length: 16 }, (_, i) => `00:${String(20 + i).padStart(2, '0')} Speaker A: ${padBody}`),
    '00:40 Speaker A: 确认沿用 cpp 引擎。',
    '00:45 Speaker B: 由陈宁负责更新 brd，截止日期为2026-12-12。',
  ].join('\r\n');
  const progResult = await buildWorkflow({
    transcript: longTranscript,
    meetingId,
    generate: async ({ prompt }) => {
      if (prompt.includes('00:40 Speaker A')) {
        return JSON.stringify({
          ...model(),
          decisions: [{
            statement: '沿用 cpp 引擎',
            status: '已确认',
            evidence_timestamp: '00:40-00:45',
            evidence_quote: '确认沿用 cpp 引擎。\n00:45 Speaker B: 由陈宁负责更新 brd，截止日期为2026-12-12。',
          }],
          action_items: [],
        });
      }
      return JSON.stringify({
        ...model(),
        decisions: [],
        action_items: prompt.includes('00:10 Speaker B') ? model().action_items : [],
      });
    },
  });
  assert.equal(progResult.artifact.decisions[0].evidence_timestamp, '00:40-00:45');
  assert.equal(progResult.transcript, longTranscript);
});
