import { mkdir, copyFile, mkdtemp, cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const staging = join(root, '.gate');
await mkdir(staging, {recursive:true});
const out = await mkdtemp(join(staging, 'meeting-bundle-'));
await mkdir(join(out,'contracts'));
const source = join(root,'plugins','meeting-workspace');
const pkg = JSON.parse(await readFile(join(source,'package.json'),'utf8'));
for (const file of ['package.json', ...pkg.files.filter(file=>file!=='contracts')]) {
  await cp(join(source,file),join(out,file),{recursive:true});
}
// One classic client entry: register helper before the main plugin factory.
await writeFile(join(out,'client.js'), (await readFile(join(source,'handoff.js'),'utf8'))+'\n'+(await readFile(join(source,'client.js'),'utf8')));
for (const file of ['meeting-rules.json','meeting-artifact.schema.json','glossary.txt']) {
  await copyFile(join(root,'contracts',file),join(out,'contracts',file));
}
console.log(out);
