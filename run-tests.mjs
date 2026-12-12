
import { run } from 'node:test';
import { tap } from 'node:test/reporters';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolve the package relative to this file so the suite runs from any cwd and
// in both the flattened package layout and meeting-assistant-dev/package.
const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, 'package');
const root = existsSync(join(pkg, 'package.json')) ? pkg : join(here, 'meeting-assistant-dev', 'package');
// Every native/*.test.js file is part of the suite; new tests need no registration.
const files = readdirSync(join(root, 'native')).filter(name => name.endsWith('.test.js')).sort().map(name => join(root, 'native', name));
let failed = 0, passed = 0;
const stream = run({ files, isolation: 'none', concurrency: 1 });
stream.on('test:fail', (d) => { failed++; console.log('FAIL', d.name, d.details?.error?.message ?? ''); });
stream.on('test:pass', (d) => { passed++; });
stream.compose(tap).pipe(process.stdout);
await new Promise((res) => stream.on('close', res));
console.log('SUMMARY passed=' + passed + ' failed=' + failed);
process.exit(failed ? 1 : 0);
