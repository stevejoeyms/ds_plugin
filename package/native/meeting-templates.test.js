import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createMeetingService } from '../service.js';
import { openStore } from '../store.js';

test('fresh install, consent, automatic selection, manual prompts, deletion and switch back', async () => {
  const dir = await mkdtemp(join(tmpdir(),'meeting-templates-'));
  const life = new AbortController();
  const prompts = [];
  try {
    const store = openStore(dir);
    const svc = createMeetingService({get:()=>null},dir,life.signal,{
      options:async()=>({models:[{provider:'p',model:'m'}],asrProviders:[{id:'sensevoice-local',location:'host-local'}]}),
      generate:async (_,args)=>{
        prompts.push(args.prompt);
        return JSON.stringify({summary:'客户诉求',scene_type:'meeting-client-discovery'});
      },
    });
    const {id} = await svc.importFile(new Request('http://localhost/',{
      method:'POST',headers:{'x-meeting-name':'q.txt'},body:'[00:01] 客户想改进配送。'
    }));
    const wait = async () => {
      for(let i=0;i<150;i++) {
        await delay(15);
        const row=await svc.dispatch('get',{id});
        if(['ready','failed'].includes(row.status))return row;
      }
      throw Error('timeout');
    };
    assert.equal((await wait()).summaryPendingReason,'upload_disabled');
    assert.equal(prompts.length,0);
    const {settings,defaultTemplates}=await svc.dispatch('settings',{});
    assert.equal(defaultTemplates.length,5);
    assert.deepEqual(settings.templates,defaultTemplates);
    await store.writeSettings({allowTranscriptUpload:true,summaryProvider:'p',summaryModel:'m'});
    const retry=async templateId=>{
      await svc.dispatch('retry',{id,templateId,templateSource:templateId?'manual':'auto',regenerate:true});
      return wait();
    };
    for(const tpl of defaultTemplates){
      const {artifact}=await retry(tpl.id);
      assert.equal(artifact.template_id,tpl.id);
      assert.equal(artifact.scene_type,tpl.id);
      assert.ok(prompts.at(-1).includes(tpl.prompt));
      assert.ok(!prompts.at(-1).includes('按整场会议'));
    }
    const personal={id:'custom-1',name:'周报',prompt:'只关注门店情况'};
    const save=templates=>svc.dispatch('settings',{settings:{templates}});
    await assert.rejects(save([personal,personal]),/重复/);
    await save([...defaultTemplates,personal]);
    const manual=await retry(personal.id);
    assert.equal(manual.artifact.template_name,personal.name);
    assert.equal(manual.artifact.scene_type,'custom');
    assert.ok(prompts.at(-1).includes(personal.prompt));
    await save(defaultTemplates);
    const count=prompts.length;
    assert.match((await retry(personal.id)).error,/模板不存在/);
    assert.equal(prompts.length,count);
    const auto=await retry('');
    assert.equal(auto.artifact.template_name,'客户访谈');
    assert.equal(auto.artifact.template_source,'auto');
    assert.ok(!prompts.at(-1).includes(personal.prompt));
  } finally {
    life.abort();
    await rm(dir,{recursive:true,force:true});
  }
});
