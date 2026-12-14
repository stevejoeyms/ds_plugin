import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { prepareLocalSpeech, cancelLocalSpeech, getLocalSpeechStatus } from './host-engine.js';
import { createLocalAsrManager } from './local-asr.js';
import { createMeetingService } from './service.js';
import { createFloatingOverlay } from './floating-overlay.js';

export const inject = ['connection'];
const base='/api/meeting-workspace/';
const headers={'Cache-Control':'no-store'};
const methods=['list','get','settings','retry','review','note','record','handoff','speaker_map','action_field','teams_status','teams_dismiss','test_external_asr','audio_devices','audio_test','status','prepare','cancel_prepare','native_overlay'];
function msg(err) {
  return String(err?.message || '会议操作失败。')
    .replace(/Bearer\s+\S+/gi,'Bearer [REDACTED]')
    .replace(/\bsk-[a-zA-Z0-9_-]{8,}/g,'sk-[REDACTED]')
    .replace(/https?:\/\/\S+/gi,'[URL]')
    .replace(/[A-Za-z]:\\[^\s]+/g,'[PATH]')
    .replace(/\/(?:Users|home|tmp|var|private)\/[^\s]+/g,'[PATH]')
    .slice(0,300);
}
async function readFrame(request) {
  const max=64000;
  if (!request.body || Number(request.headers.get('content-length'))>max) return null;
  const reader=request.body.getReader(), chunks=[]; let size=0;
  try {
    for (;;) {
      const next=await reader.read();
      if(next.done) break;
      size+=next.value.byteLength;
      if(size>max) { await reader.cancel(); return null; }
      chunks.push(next.value);
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)));
  } catch { return null; } finally { reader.releaseLock(); }
}

export function apply(ctx,config={}) {
  const life=new AbortController();
  ctx.effect(()=>()=>life.abort(),'meeting workspace lifetime');
  const root=resolve(config.dataDir || join(process.env.DSH_HOME?.trim()||join(homedir(),'.dsh'),'meeting-workspace-v2',process.env.DSH_PROFILE?.match(/^[a-z0-9_.-]+$/i)?.[0] || 'default'));
  const localAsr=createLocalAsrManager({root,signal:life.signal});
  const service=createMeetingService(ctx,root,life.signal,{localAsr});
  const nativeOverlay=createFloatingOverlay({service,signal:life.signal,profileName:ctx.get?.('profileContext')?.name,dataDir:root});
  function nativeOperation(payload) {
    if (payload.action === 'status') return nativeOverlay.status();
    if (payload.action === 'open') return nativeOverlay.open({padMeetingId:payload.padMeetingId});
    if (payload.action === 'return') return nativeOverlay.requestReturn();
    throw new Error('无效的桌面小窗操作。');
  }
  for(const name of methods) ctx.connection.fetch.register({
    path:base+name,methods:['POST'],requestBody:'streaming',
    async fetch(request) {
      if(request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json') return new Response(null,{status:415});
      const frame=await readFrame(request);
      if(frame?.type!=='client-request'||frame.method!=='meeting-workspace/'+name||typeof frame.rpcId!=='string'||!frame.payload||typeof frame.payload!=='object'||Array.isArray(frame.payload)) return new Response(null,{status:400});
      let result;
      try {
        result={ok:true,value:name==='status'?getLocalSpeechStatus(ctx,localAsr):name==='prepare'?prepareLocalSpeech(ctx,frame.payload,localAsr):name==='cancel_prepare'?cancelLocalSpeech(ctx,localAsr):name==='native_overlay'?await nativeOperation(frame.payload):await service.dispatch(name,frame.payload)};
      }
      catch(err) { result={ok:false,error:{code:'meeting/failed',message:msg(err),details:{}}}; }
      return Response.json({type:'server-response',rpcId:frame.rpcId,result},{headers});
    },
  });
  ctx.connection.fetch.register({path:base+'import',methods:['POST'],requestBody:'streaming',async fetch(request) {
    try { return Response.json(await service.importFile(request),{headers,status:201}); }
    catch(err) { return Response.json({message:msg(err)},{headers,status:400}); }
  }});
  ctx.connection.fetch.register({path:base+'attach-system-audio',methods:['POST'],requestBody:'streaming',async fetch(request) {
    try { return Response.json(await service.attachSystemAudio(request),{headers,status:200}); }
    catch(err) { return Response.json({message:msg(err)},{headers,status:400}); }
  }});
  ctx.connection.fetch.register({path:base+'media',methods:['GET','HEAD'],requestBody:'buffered',fetch:request=>service.media(request)});
}
