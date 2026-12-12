
import { run } from 'node:test';
import { tap } from 'node:test/reporters';
const files = [
  'meeting-assistant-dev/package/native/recorder-recovery.test.js',
  'meeting-assistant-dev/package/native/recorder-health.test.js',
  'meeting-assistant-dev/package/native/recorder-protocol.test.js',
  'meeting-assistant-dev/package/native/recorder-system-audio.test.js',
  'meeting-assistant-dev/package/native/teams-monitor.test.js',
];
let failed = 0, passed = 0;
const stream = run({ files, isolation: 'none', concurrency: 1 });
stream.on('test:fail', (d) => { failed++; console.log('FAIL', d.name, d.details?.error?.message ?? ''); });
stream.on('test:pass', (d) => { passed++; });
stream.compose(tap).pipe(process.stdout);
await new Promise((res) => stream.on('close', res));
console.log('SUMMARY passed=' + passed + ' failed=' + failed);
process.exit(failed ? 1 : 0);
