import { createHash } from 'node:crypto';
import { access, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const staging = join(root, '.gate');
await mkdir(staging, {recursive:true});
const out = await mkdtemp(join(staging, 'meeting-bundle-'));
await mkdir(join(out,'contracts'));
const source = join(root,'plugins','meeting-workspace');
const pkg = JSON.parse(await readFile(join(source,'package.json'),'utf8'));

// 1. Every declared bundle entry must exist in the source tree.
const missing = [];
// contracts/ lives at the repository root and is copied separately below.
for (const file of pkg.files.filter((file) => file !== 'contracts')) {
  try { await access(join(source, file)); }
  catch { missing.push(file); }
}
if (missing.length) throw new Error('package.json files references missing entries: ' + missing.join(', '));

for (const file of ['package.json', ...pkg.files.filter(file=>file!=='contracts')]) {
  await cp(join(source,file),join(out,file),{recursive:true});
}
// One classic client entry: register helper before the main plugin factory.
await writeFile(join(out,'client.js'), (await readFile(join(source,'handoff.js'),'utf8'))+'\n'+(await readFile(join(source,'client.js'),'utf8')));
for (const file of ['meeting-rules.json','meeting-artifact.schema.json','glossary.txt']) {
  await copyFile(join(root,'contracts',file),join(out,'contracts',file));
}

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else files.push(full);
  }
  return files;
}

// 2. Every relative import inside the staged bundle must resolve. This is what catches a new
//    runtime module (e.g. teams-monitor.js) that someone forgot to add to "files".
const unresolved = [];
for (const file of await walk(out)) {
  if (!file.endsWith('.js')) continue;
  const text = await readFile(file, 'utf8');
  for (const match of text.matchAll(/from\s+'(\.\.?\/[^']+)'/g)) {
    const target = join(dirname(file), match[1]);
    try { await access(target); }
    catch { unresolved.push(relative(out, target) + ' (imported by ' + relative(out, file) + ')'); }
  }
}
if (unresolved.length) throw new Error('staged bundle has unresolved imports: ' + unresolved.join('; '));

// 3. Manifest of every staged file so an installed Desktop copy can be diffed byte-for-byte.
const manifest = { createdAt: new Date().toISOString(), source: relative(root, source).split('\\').join('/'), files: {} };
let bytes = 0;
for (const file of await walk(out)) {
  const content = await readFile(file);
  bytes += content.length;
  manifest.files[relative(out, file).split('\\').join('/')] = {
    bytes: content.length,
    sha256: createHash('sha256').update(content).digest('hex'),
  };
}
await writeFile(join(out, 'manifest-sha256.json'), JSON.stringify(manifest, null, 2) + '\n');
await rm(join(out, '.DS_Store'), { force: true }).catch(() => {});

console.error('staged ' + Object.keys(manifest.files).length + ' files, ' + bytes + ' bytes');
console.log(out);
