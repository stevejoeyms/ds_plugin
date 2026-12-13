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

test('aliases preserve the model’s unconfirmed status and reject ambiguous JSON', async () => {
  for (const line of ['建议最终决定先开放两家门店。', '未决定先开放两家门店。', '决定先开放两家门店？', '建议决定先开放两家门店。决定先开放两家门店。']) {
    const result = await generate({ title: '试点', summary: '讨论范围', decisions: [
      { statement: '开放门店', status: '未确认', evidenceTimestamp: '00:01', evidenceQuote: '决定先开放两家门店' },
    ] }, '[00:01] ' + line);
    assert.deepEqual(result.decisions, [], line);
  }
  await assert.rejects(generate('{"summary":"甲"} {"summary":"乙"}'), { code: 'ERR_SCHEMA_VIOLATION' });
  await assert.rejects(generate('# 纪要\n决定上线。'), { code: 'ERR_SCHEMA_VIOLATION' });
});

test('model owns decisions and dates, even with cancellation or words like 建议 in evidence', async () => {
  const quote = '讨论建议后决定取消旧计划。';
  const task = 'A.J. 接手回归，赶在下一次封板前给结果。';
  const result = await generate({
    title:'版本', date:'本月最后一个工作日', summary:'14:30 对齐',
    decisions:[{statement:'取消旧计划',status:'已确认',evidence_timestamp:'00:01',evidence_quote:quote}],
    action_items:[
      {task:'回归',owner:'A.J.',due_date:'下一次封板前',evidence_timestamp:'00:15',evidence_quote:task},
      {task:'复盘',owner:' ',due_date:null,evidence_timestamp:'00:32',evidence_quote:'安排复盘'},
    ],
  }, '[00:01] '+quote+'\n[00:15] '+task+'\n[00:32] 安排复盘。');
  assert.equal(result.date,'本月最后一个工作日');
  assert.equal(result.decisions[0].statement,'取消旧计划');
  assert.deepEqual(result.action_items.map(a=>[a.owner,a.due_date]),[['A.J.','下一次封板前'],['待确认','待确认']]);
  assert.match(buildCleanOutputs(result).plain,/14:30/);
});

test('auto follows the model, unknown scene falls back, and long meetings keep the initial focus', async () => {
  const prompts=[];
  const model = scene_type => JSON.stringify({scene_type,summary:'确定试点范围'});
  const result = await buildWorkflow({meetingId:'long',transcript:transcript.repeat(220),generate:async ({prompt})=>{
    prompts.push(prompt);
    return model(prompts.length===1?'meeting-client-discovery':'meeting-requirements-review');
  }});
  assert.ok(prompts.length>1);
  assert.match(prompts[0],/meeting-tech-design/);
  for (const prompt of prompts.slice(1)) {
    assert.match(prompt,/客户访谈/);
    assert.doesNotMatch(prompt,/meeting-tech-design/);
  }
  assert.equal(result.artifact.template_name,'客户访谈');
  assert.equal(result.artifact.template_source,'auto');
  assert.equal((await generate({summary:'试点',scene_type:'unknown'})).template_id,'meeting-minutes');
});
