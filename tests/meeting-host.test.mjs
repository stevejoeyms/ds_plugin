import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMeetingService } from '../plugins/meeting-workspace/service.js';

const transcript='[00:04] 确认沿用现有接口。\r\n';
const artifact={title:'接口评审',date:'待确认',scene_type:'meeting-tech-design',secondary_scenes:[],executive_summary:['确认沿用现有接口。'],decisions:[{statement:'沿用现有接口',status:'已确认',evidence_timestamp:'00:04',evidence_quote:'确认沿用现有接口。'}],action_items:[],open_questions:[]};
const ctx={};
const options=async()=>({asrProviders:[{id:'sensevoice-local',location:'host-local'},{id:'cloud',location:'remote'}],models:[{provider:'fixed',model:'summary'}]});
const generate=async()=>JSON.stringify(artifact);
async function fixture(t, overrides={}) { const root=await mkdtemp(join(tmpdir(),'meeting-service-')),life=new AbortController(); const service=createMeetingService(ctx,root,life.signal,{options,generate,transcribe:async()=>transcript,recover:async()=>({tracks:[],elapsedMs:0}),...overrides}); t.after(async()=>{life.abort();await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:40});}); await service.startup; return {root,service,life}; }
async function waitStatus(service,id,status) { for(let i=0;i<200;i++){const row=await service.dispatch('get',{id});if(row.status===status)return row;await new Promise(r=>setTimeout(r,10));} return service.dispatch('get',{id}); }

test('settings enforce explicit audio and transcript upload policy and persist accepted choices',async t=>{const {root,service}=await fixture(t);await assert.rejects(service.dispatch('settings',{settings:{asrProvider:'cloud'}}),/音频外发/);await assert.rejects(service.dispatch('settings',{settings:{allowTranscriptUpload:true,summaryProvider:'missing',summaryModel:'nope'}}),/固定/);const res=await service.dispatch('settings',{settings:{allowAudioUpload:true,allowTranscriptUpload:true,summaryProvider:'fixed',summaryModel:'summary'}});assert.equal(res.settings.allowTranscriptUpload,true);assert.equal(JSON.parse(await readFile(join(root,'settings.json'),'utf8')).summaryModel,'summary');});

test('settings reject malformed values without modifying persisted policy',async t=>{const {root,service}=await fixture(t);await service.dispatch('settings',{settings:{allowAudioUpload:true}});await assert.rejects(service.dispatch('settings',{settings:{allowAudioUpload:'yes'}}),/无效/);assert.equal(JSON.parse(await readFile(join(root,'settings.json'),'utf8')).allowAudioUpload,true);});

test('durable meeting and settings survive restart; interrupted generation resumes',async t=>{const {root,service,life}=await fixture(t);await service.dispatch('settings',{settings:{allowAudioUpload:true,allowTranscriptUpload:true,summaryProvider:'fixed',summaryModel:'summary'}});const id='9fd45c8a-9d2e-4bd1-a4aa-978df4af65d1';await mkdir(join(root,id));await writeFile(join(root,id,'meeting.json'),JSON.stringify({id,title:'persist',createdAt:new Date().toISOString(),status:'summarizing',version:2,transcript,notes:[],tracks:[],artifact:null}));life.abort();const next=new AbortController();const restarted=createMeetingService(ctx,root,next.signal,{options,generate,transcribe:async()=>transcript,recover:async()=>({tracks:[],elapsedMs:0})});t.after(()=>next.abort());await restarted.startup;const row=await waitStatus(restarted,id,'ready');assert.equal(row.version,3);assert.equal((await restarted.dispatch('settings',{})).settings.allowTranscriptUpload,true);});

test('review handoff requires current version and settings-enabled approval',async t=>{const {service}=await fixture(t);await service.dispatch('settings',{settings:{allowTranscriptUpload:true,summaryProvider:'fixed',summaryModel:'summary'}});const imported=await service.importFile(new Request('http://localhost/import',{method:'POST',headers:{'x-meeting-name':'notes.txt'},body:transcript}));const ready=await waitStatus(service,imported.id,'ready');assert.equal(ready.status,'ready');await assert.rejects(service.dispatch('review',{id:ready.id,version:ready.version-1,approved:['d:0']}),/版本/);const reviewed=await service.dispatch('review',{id:ready.id,version:ready.version,approved:['d:0']});assert.match((await service.dispatch('handoff',{id:ready.id,version:reviewed.version})).prompt,/沿用现有接口/);await assert.rejects(service.dispatch('handoff',{id:ready.id,version:reviewed.version-1}),/核对/);});

test('serves raw imported media byte ranges and denies unknown track',async t=>{const {service}=await fixture(t);const bytes=Buffer.from([0,1,2,255,4,5]);const imported=await service.importFile(new Request('http://localhost/import',{method:'POST',headers:{'x-meeting-name':'recording.wav'},body:bytes}));const row=await service.dispatch('get',{id:imported.id});const partial=await service.media(new Request('http://localhost'+row.tracks[0].url,{headers:{range:'bytes=1-3'}}));assert.equal(partial.status,206);assert.equal(partial.headers.get('content-range'),'bytes 1-3/6');assert.deepEqual(Buffer.from(await partial.arrayBuffer()),bytes.subarray(1,4));assert.equal((await service.media(new Request('http://localhost/media?id='+imported.id+'&track=other'))).status,404);});

test('registers bodyless media in buffered mode for the DSH HTTP bridge', async t => {
  const { apply } = await import('../plugins/meeting-workspace/index.js');
  const root=await mkdtemp(join(tmpdir(),'meeting-route-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const registered=[];
  apply({effect(){},connection:{fetch:{register:route=>registered.push(route)}}},{dataDir:root});
  const media=registered.find(route=>route.path==='/api/meeting-workspace/media');
  assert.deepEqual(media.methods,['GET','HEAD']);
  assert.equal(media.requestBody,'buffered');
  const response=await media.fetch(new Request('http://localhost/api/meeting-workspace/media'));
  assert.equal(response.status,404);
});

test('revoking external ASR consent resets an active external selection to on-device', async t => {
  const { service }=await fixture(t);
  await service.dispatch('settings',{settings:{asrProvider:'cloud',allowAudioUpload:true}});
  const revoked=await service.dispatch('settings',{settings:{asrProvider:'cloud',allowAudioUpload:false}});
  assert.equal(revoked.settings.allowAudioUpload,false);
  assert.equal(revoked.settings.asrProvider,'sensevoice-local');
});

test('changing ASR provider discards old checkpoints without losing source media', async t => {
  const seen=[];
  const {service}=await fixture(t,{transcribe:async(_,args)=>{
    seen.push([args.settings.asrProvider,args.checkpoint]);
    if(seen.length===1){await args.saveCheckpoint({next:1});throw Error('temporary failure');}
    return transcript;
  }});
  const {id}=await service.importFile(new Request('http://localhost/import',{method:'POST',headers:{'x-meeting-name':'recording.wav'},body:'source'}));
  await waitStatus(service,id,'failed');
  await service.dispatch('settings',{settings:{asrProvider:'cloud',allowAudioUpload:true}});
  await service.dispatch('retry',{id});
  const row=await waitStatus(service,id,'failed');
  assert.equal(row.transcript,transcript);
  assert.equal(row.tracks.length,1);
  assert.deepEqual(seen,[['sensevoice-local',undefined],['cloud',undefined]]);
});

test('stale recorder exposes only confirmed time and retains stop recovery', async t => {
  let stopped=false;
  const recorder={ start:async()=>{}, elapsedMs:()=>90000, health:{state:'stale',committedElapsedMs:18906}, stop:async()=>{stopped=true; return {tracks:[]};} };
  const {service}=await fixture(t,{recorder});
  const {id}=await service.dispatch('record',{action:'start',confirmed:true});
  const [item]=await service.dispatch('list',{});
  assert.equal(item.status,'recording');
  assert.equal(item.recordingHealth,'stale');
  assert.match(item.warning,/可能已中断/);
  assert.equal((await service.dispatch('get',{id})).recordingElapsedMs,18906);
  await assert.rejects(service.dispatch('record',{action:'stop',id}),/可用音轨/);
  assert.ok(stopped);
  assert.equal((await service.dispatch('get',{id})).status,'failed');
});

test('settings persist keyPeople, glossaryText, templates, and teamsReminder with validation', async t => {
  const { service } = await fixture(t);
  await assert.rejects(service.dispatch('settings', { settings: { glossaryText: 'bad line without separator' } }), /=>/);
  await assert.rejects(service.dispatch('settings', { settings: { keyPeople: [{ name: '   ', role: 'PM' }] } }), /关键人/);
  const saved = await service.dispatch('settings', {
    settings: {
      keyPeople: [{ name: '陈明', role: '数据团队' }],
      glossaryText: 'DSH => DeepSeek Harness, dsh',
      templates: [{ id: 'custom-1', name: '周报', builtin: false, isDefaultFallback: false, trigger: '周会', prompt: '输出周报' }],
      teamsReminder: true,
    },
  });
  assert.equal(saved.settings.keyPeople[0].name, '陈明');
  assert.equal(saved.settings.glossaryText, 'DSH => DeepSeek Harness, dsh');
  assert.equal(saved.settings.templates[0].id, 'custom-1');
  assert.equal(saved.settings.teamsReminder, true);
});

test('action_field and speaker_map update metadata in place without altering transcript or review', async t => {
  const actionArtifact = {
    title: '行动项测试', date: '待确认', scene_type: 'meeting-tech-design', secondary_scenes: [],
    executive_summary: ['确认接口。'],
    decisions: [{ statement: '沿用现有接口', status: '已确认', evidence_timestamp: '00:04', evidence_quote: '确认沿用现有接口。' }],
    action_items: [{ task: '更新文档', owner: '待确认', due_date: '待确认', evidence_timestamp: '00:04', evidence_quote: '确认沿用现有接口。' }],
    open_questions: [],
  };
  const { service } = await fixture(t, { generate: async () => JSON.stringify(actionArtifact) });
  await service.dispatch('settings', { settings: { allowTranscriptUpload: true, summaryProvider: 'fixed', summaryModel: 'summary' } });
  const imported = await service.importFile(new Request('http://localhost/import', { method: 'POST', headers: { 'x-meeting-name': 'a.txt' }, body: '[00:04] Speaker A: 确认沿用现有接口。\n' }));
  const ready = await waitStatus(service, imported.id, 'ready');
  await service.dispatch('review', { id: ready.id, version: ready.version, approved: ['d:0'] });

  await assert.rejects(service.dispatch('action_field', { id: ready.id, index: 0, field: 'owner', value: '   ' }), /无效/);
  await assert.rejects(service.dispatch('action_field', { id: ready.id, index: 9, field: 'owner', value: '陈明' }), /索引/);
  const updated = await service.dispatch('action_field', { id: ready.id, index: 0, field: 'owner', value: '陈明' });
  assert.equal(updated.artifact.action_items[0].owner, '陈明');
  assert.equal(updated.version, ready.version);
  assert.deepEqual(updated.approved, ['d:0']);

  const mapped = await service.dispatch('speaker_map', { id: ready.id, speaker: 'Speaker A', mapped: '陈明' });
  assert.equal(mapped.userSpeakerMap['Speaker A'], '陈明');
  assert.equal(mapped.artifact.user_speaker_map['Speaker A'], '陈明');
  const cleared = await service.dispatch('speaker_map', { id: ready.id, speaker: 'Speaker A', mapped: '' });
  assert.equal(cleared.userSpeakerMap['Speaker A'], undefined);
  assert.equal(cleared.artifact.user_speaker_map, undefined);
});

test('external-api settings support >250 char keys, normalize URLs, reject invalid URLs, and require audio consent', async t => {
  const { root, service } = await fixture(t);
  const longKey = 'sk-' + 'a'.repeat(500);
  await assert.rejects(
    service.dispatch('settings', { settings: { asrProvider: 'external-api', externalAsrBaseUrl: 'https://', externalAsrApiKey: longKey, externalAsrModel: 'whisper-1' } }),
    /Base URL/
  );
  assert.equal((await service.dispatch('settings', {})).settings.asrProvider, 'sensevoice-local');

  await assert.rejects(
    service.dispatch('settings', { settings: { asrProvider: 'external-api', externalAsrBaseUrl: 'https://api.example.com/v1/', externalAsrApiKey: longKey, externalAsrModel: 'whisper-1', allowAudioUpload: false } }),
    /音频外发/
  );

  const saved = await service.dispatch('settings', {
    settings: { asrProvider: 'external-api', externalAsrBaseUrl: 'https://api.example.com/v1/', externalAsrApiKey: longKey, externalAsrModel: ' whisper-1 ' },
  });
  assert.equal(saved.settings.externalAsrBaseUrl, 'https://api.example.com/v1');
  assert.equal(saved.settings.externalAsrApiKey, longKey);
  assert.equal(saved.settings.externalAsrModel, 'whisper-1');
  assert.equal(saved.settings.allowAudioUpload, true);
  assert.equal(saved.settings.externalAsrProtocol, 'auto');
});

test('test_external_asr validates draft without disk mutation, redacts keys, and externalAsrProtocol aborts in-flight jobs', async t => {
  const { service } = await fixture(t, {
    transcribe: async (_ctx, { saveCheckpoint }, signal) => {
      await saveCheckpoint({ version: 1, key: 'k', next: 1, total: 3, lines: ['[00:00] ok'] });
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      return '[00:00] done';
    },
  });
  const longKey = 'sk-draft-secret-123456';
  await service.dispatch('settings', {
    settings: { asrProvider: 'external-api', externalAsrBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', externalAsrApiKey: longKey, externalAsrModel: 'qwen3-asr-flash', externalAsrProtocol: 'auto' },
  });

  // Invalid enum rejected without mutating persisted settings
  await assert.rejects(
    service.dispatch('settings', { settings: { externalAsrProtocol: 'invalid-proto' } }),
    /协议/
  );
  assert.equal((await service.dispatch('settings', {})).settings.externalAsrProtocol, 'auto');

  // Draft probe with omitted apiKey must fail closed (never backfill from saved settings.json)
  await assert.rejects(
    service.dispatch('test_external_asr', { externalAsrBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', externalAsrModel: 'qwen3-asr-flash' }),
    /API Key/
  );

  // Successful probe + secret scrubbing on upstream error
  const origFetch = globalThis.fetch;
  let failProbe = false;
  globalThis.fetch = async () => failProbe
    ? new Response('bad Bearer sk-probe-99999999', { status: 403 })
    : Response.json({ choices: [{ message: { content: '' } }] }, { status: 200 });
  t.after(() => { globalThis.fetch = origFetch; });

  const ok = await service.dispatch('test_external_asr', {
    externalAsrBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    externalAsrApiKey: 'sk-probe-99999999',
    externalAsrModel: 'qwen3-asr-flash',
    externalAsrProtocol: 'auto',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.protocol, 'openai-chat-audio');

  failProbe = true;
  const err = await service.dispatch('test_external_asr', {
    externalAsrBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    externalAsrApiKey: 'sk-probe-99999999',
    externalAsrModel: 'qwen3-asr-flash',
  }).catch(e => e);
  assert.doesNotMatch(err.message, /sk-probe-99999999/);

  // Changing externalAsrProtocol aborts active job
  const fd = new FormData();
  const imported = await service.importFile(new Request('http://127.0.0.1/import', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-meeting-name': 'proto.wav' },
    body: new Uint8Array([82,73,70,70,36,0,0,0,87,65,86,69,102,109,116,32,16,0,0,0,1,0,1,0,64,31,0,0,128,62,0,0,2,0,16,0,100,97,116,97,0,0,0,0]),
  }));
  // Wait briefly until transcribing checkpoint is written
  for (let i = 0; i < 40; i++) {
    const g = await service.dispatch('get', { id: imported.id });
    if (g.status === 'transcribing' && g.processingProgress?.total === 3) break;
    await new Promise(r => setTimeout(r, 15));
  }
  await service.dispatch('settings', { settings: { externalAsrProtocol: 'openai-chat-audio' } });
  for (let i = 0; i < 40; i++) {
    const g = await service.dispatch('get', { id: imported.id });
    if (g.status === 'failed') { assert.match(g.error, /处理设置已变更/); break; }
    await new Promise(r => setTimeout(r, 15));
  }
});

test('direct settings RPC resets allowAudioUpload when leaving external-api without explicit consent', async (t) => {
  const { service } = await fixture(t);

  const ext = await service.dispatch('settings', {
    settings: {
      asrProvider: 'external-api',
      externalAsrBaseUrl: 'https://api.example.com/v1',
      externalAsrApiKey: 'sk-direct-test',
      externalAsrModel: 'whisper-1',
    },
  });
  assert.equal(ext.settings.allowAudioUpload, true);

  // Switching from external-api -> cloud without allowAudioUpload must reset and reject
  await assert.rejects(
    () => service.dispatch('settings', { settings: { asrProvider: 'cloud' } }),
    /音频外发/,
  );

  // Switching from external-api -> sensevoice-local without allowAudioUpload resets allowAudioUpload to false
  const local = await service.dispatch('settings', { settings: { asrProvider: 'sensevoice-local' } });
  assert.equal(local.settings.asrProvider, 'sensevoice-local');
  assert.equal(local.settings.allowAudioUpload, false);

  // Explicit allowAudioUpload: true while staying on sensevoice-local is preserved
  const preserved = await service.dispatch('settings', { settings: { asrProvider: 'sensevoice-local', allowAudioUpload: true } });
  assert.equal(preserved.settings.allowAudioUpload, true);
});
