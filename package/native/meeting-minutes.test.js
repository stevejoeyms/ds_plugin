import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { buildWorkflow } from '../workflow.js';

// Exercise the actual classic-script formatter without adding a public client API.
const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const { buildCleanOutputs, minuteView } = runInNewContext(
  client.slice(client.indexOf('    function escHtml('), client.indexOf('    function download(')) +
  '\n({buildCleanOutputs, minuteView})',
  { rows: v => Array.isArray(v) ? v : [], text: v => typeof v === 'string' ? v : '' },
);

const transcript = '[00:01] 之前有人建议全量。最终决定先开放两家门店。\n[00:15] 林青负责整理测试脚本的补丁，最晚12月18日提交。\n[00:32] 海外门店是否纳入？';
const generate = async (model, source = transcript) => (await buildWorkflow({
  meetingId: 'pilot', transcript: source,
  generate: async () => typeof model === 'string' ? model : JSON.stringify(model),
})).artifact;

test('pilot review: distinguish a final decision from earlier suggestions and keep missing quotes private', async () => {
  const result = await generate({
    title: '门店试点', executive_summary: ['试点范围收窄。', '扩大范围'],
    decisions: [
      { status: '已确认', statement: '先开放两家门店', evidence_timestamp: '00:01', evidence_quote: '最终决定先开放两家门店' },
      { status: '已确认', statement: '扩大范围', evidence_timestamp: '00:01', evidence_quote: '全量上线' },
    ],
    action_items: [{ task: '修补测试脚本', evidence_timestamp: '00:15', evidence_quote: '测试脚本补丁' }],
    open_questions: [{ question: '海外门店是否纳入？' }],
  });
  assert.equal(result.decisions.length, 1);
  assert.equal(result.action_items.length, 0);
  assert.equal(minuteView(result).review.length, 2);
  for (const output of Object.values(buildCleanOutputs(result))) {
    assert.match(output, /先开放两家门店/);
    assert.match(output, /海外门店是否纳入/);
    assert.doesNotMatch(output, /扩大范围|ERR_|修补测试脚本|待核|会议类型|暂无|00:01/);
  }
});

test('JSON variants normalize lists, aliases, nested evidence, time ranges and HTML safely', async () => {
  const model = {
    会议标题: '试点 <img>', executiveSummary: '## 摘要\n- **试点范围**收窄\n2. 计划在 14:30 碰头',
    决策: '建议全量上线',
    actionItems: { 事项: '整理补丁', 负责人: '林青', dueDate: '12月18日', evidence: {
      timestamp: '[00:15]～[00:16]', quote: '林青负责整理测试脚本的补丁，最晚12月18日提交。' } },
    openQuestions: '海外门店是否纳入？',
  };
  const result = await generate('以下为纪要\n~~~JSON\n' + JSON.stringify(model) + '\n~~~');
  assert.deepEqual(result.executive_summary, ['试点范围收窄', '计划在 14:30 碰头']);
  assert.equal(result.decisions.length, 0);
  assert.equal(result.action_items[0].due_date, '12月18日');
  assert.equal(result.action_items[0].owner, '林青');
  const output = buildCleanOutputs(result);
  assert.match(output.html, /&lt;img&gt;/);
  assert.doesNotMatch(output.html, /<img>|建议全量上线/);
  assert.match(output.plain, /14:30/);
  assert.match(output.plain, /海外门店/);
  const object = await generate({ 标题: '试点', 摘要: [{ text: '试点范围收窄' }, { 内容: '等待反馈' }] });
  assert.deepEqual(object.executive_summary, ['试点范围收窄', '等待反馈']);
});

test('legacy minutes keep original objects and business clock times, hide internal remarks from copies', () => {
  const old = { title: '试点', executive_summary: ['[00:01] 试点范围收窄', '门店 14:30 开门（00:32）'],
    open_questions: [{ question: '内部候选', context: '决策证据待核：[ERR_MISSING_EVIDENCE] 原文缺失' },
      { question: '会议类型待确认', context: '暂使用通用纪要。' }] };
  const original = structuredClone(old);
  for (const output of Object.values(buildCleanOutputs(old))) {
    assert.doesNotMatch(output, /00:01|00:32|内部候选|ERR_|会议类型|暂无/);
    assert.match(output, /14:30/);
  }
  assert.deepEqual(old, original);
});

test('negated, tentative, ambiguous and fabricated quotes cannot be promoted by aliases', async () => {
  for (const line of ['建议最终决定先开放两家门店。', '未决定先开放两家门店。', '决定先开放两家门店？', '建议决定先开放两家门店。决定先开放两家门店。']) {
    const result = await generate({ title: '试点', summary: '讨论范围', decisions: [
      { statement: '开放门店', status: 'confirmed', evidenceTimestamp: '00:01', evidenceQuote: '决定先开放两家门店' },
    ] }, '[00:01] ' + line);
    assert.deepEqual(result.decisions, [], line);
  }
  await assert.rejects(generate('{"summary":"甲"} {"summary":"乙"}'), { code: 'ERR_SCHEMA_VIOLATION' });
  await assert.rejects(generate('# 纪要\n决定上线。'), { code: 'ERR_SCHEMA_VIOLATION' });
});

test('an assignment must not inherit a neighbouring owner or survive a negated quote', async () => {
  const result = await generate({
    title: '门店试点', summary: '14:30 对齐进展', action_items: [
      { task: '回归', owner: '林青', evidence_quote: '负责回归', evidence_timestamp: '00:01' },
      { task: '核对数据', owner: '林青', due_date: '12月18日', evidence_quote: '请核对数据', evidence_timestamp: '00:01' },
    ],
  }, '[00:01] 林青不负责回归。林青负责补丁，最晚12月18日提交。请核对数据。');
  assert.equal(result.action_items.length, 1);
  assert.equal(result.action_items[0].owner, '待确认');
  assert.equal(result.action_items[0].due_date, '待确认');
  assert.match(buildCleanOutputs(result).plain, /14:30 对齐进展/);
});

test('retain explicit self-assignments and verbatim relative deadlines only', async () => {
  for (const [quote, owner, date, expectedOwner, expectedDate] of [
    ['我是小王，我负责修复重复退款的问题，周四下午5点之前提交测试结果。','小王','周四下午5点之前','小王','周四下午5点之前'],
    ['我是小林，周五中午之前，我会把常见问题整理好，发给门店。','小林','周五中午','小林','周五中午'],
    ['我是小林，下周五之前小王负责提交。','小林','周五','待确认','待确认'],
    ['我是小林，我争取周五之前提交。','小林','周五之前','待确认','待确认'],
    ['我是小林，我会整理文档，周五开会。','小林','周五','小林','待确认'],
  ]) {
    const result = await generate({title:'试点',summary:'试点',action_items:[{task:'准备',owner,due_date:date,evidence_quote:quote,evidence_timestamp:'00:01'}]},'[00:01] '+quote);
    assert.equal(result.action_items[0].owner,expectedOwner,quote);
    assert.equal(result.action_items[0].due_date,expectedDate,quote);
  }
});

test('an unresolved date does not veto the agreed scope or justify a guessed date', async () => {
  for (const [suffix, statement, accepted] of [
    ['具体日期还没有定','上海两家门店试点',1],
    ['具体日期还没有定','周一上海两家门店试点',0],
    ['具体日期还没有定','12月18日试点',0],
    ['但被否决','上海两家门店试点',0],
    ['范围还没有定','上海两家门店试点',0],
  ]) {
    const quote='今天决定在上海两家门店试点，全国上线暂缓，'+suffix+'。';
    const result=await generate({title:'试点',summary:'试点',decisions:[{statement,status:'已确认',evidence_timestamp:'00:30',evidence_quote:quote}]},'[00:30] '+quote);
    assert.equal(result.decisions.length,accepted,quote);
  }
});
