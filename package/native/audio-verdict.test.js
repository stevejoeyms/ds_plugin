import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { probeAudioDevices } from '../recorder.js';

function replay(samples, onTelemetry) {
  return probeAudioDevices({onTelemetry, spawnProbe() {
    const p = Object.assign(new EventEmitter(), {stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
    setImmediate(() => {
      for (const sample of samples) p.stdout.write('telemetry '+JSON.stringify(sample)+'\n');
      p.stdout.end();
      setImmediate(() => p.emit('close',0));
    });
    return p;
  }});
}

test('probe keeps both independent peaks and last metadata without changing live levels', async () => {
  const live = [];
  const samples = [0,0,0,.118,.145,.107,.050,.024,.011,.007,0].map((sysRms,i)=>({sysRms,micRms:i===1?.22:0,ms:i*300}));
  const {telemetry} = await replay(samples, x => live.push(x));
  assert.deepEqual(live,samples);
  assert.deepEqual(telemetry,{sysRms:.145,micRms:.22,ms:3000});
  assert.equal((await replay([])).telemetry,null);
  assert.equal((await replay([{sysRms:0}])).telemetry.sysRms,0);
});

test('pinned silence warning needs both thresholds and clears on sound, pause or missing telemetry', () => {
  const src = readFileSync(new URL('../client.js',import.meta.url),'utf8');
  const code = src.slice(src.indexOf('const SILENCE_RMS ='),src.indexOf('function RecordControls('));
  const render = runInNewContext(code+'\nDualTelemetry',{recording:()=>true,recordingFault:()=>false,h:(...args)=>args});
  function shown(sysSilentMs,elapsed=26000,sysFollow=false,status='recording') {
    const meeting = {status,recordingElapsedMs:elapsed,recordingTelemetry:{sysRms:0,sysSilentMs,sysFollow}};
    return JSON.stringify(render({meeting})).includes('系统无声');
  }
  assert.equal(shown(10000),true);
  for (const args of [[9999],[10000,25000],[0],[undefined],[11000,26000,true],[11000,26000,false,'paused']]) {
    assert.equal(shown(...args),false);
  }
});
