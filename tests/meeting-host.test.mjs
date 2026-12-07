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
async function fixture(t, overrides={}) { const root=await mkdtemp(join(tmpdir(),'meeting-service-')),life=new AbortController(); const service=createMeetingService(ctx,root,life.signal,{options,generate,transcribe:async()=>transcript,recover:async()=>({tracks:[],elapsedMs:0}),...overrides}); t.after(async()=>{life.abort();await rm(root,{recursive:true,force:true});}); await service.startup; return {root,service,life}; }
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
});
