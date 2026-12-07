import { randomUUID } from 'node:crypto';
import { mkdir, readFile, open, rename, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

export const validId = value => typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (err) { if (err.code === 'ENOENT') return fallback; throw err; }
}

// One DSH profile owner, one serialized writer per meeting. Commit by replacing the whole revision.
export async function atomicJson(path, value) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    const file = await open(temp, 'wx', 0o600);
    try { await file.writeFile(JSON.stringify(value)); await file.sync(); }
    finally { await file.close(); }
    for (let i = 0; ; i++) {
      try { await rename(temp, path); break; }
      catch (err) {
        if (i >= 8 || !['EACCES','EPERM','EBUSY'].includes(err.code)) throw err;
        await new Promise(resolve => setTimeout(resolve, 15 * (i + 1)));
      }
    }
  } finally { await rm(temp, { force: true }).catch(() => {}); }
}

export function openStore(root) {
  const dir = id => { if (!validId(id)) throw Error('会议不存在。'); return join(root, id); };
  const state = id => join(dir(id), 'meeting.json');
  const settingsPath = join(root, 'settings.json');
  const ensure = () => mkdir(root, { recursive: true, mode: 0o700 });
  const writes = new Map();
  function serialize(key, work) {
    const next = (writes.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
    writes.set(key, next);
    const clear = () => { if (writes.get(key) === next) writes.delete(key); };
    next.then(clear, clear);
    return next;
  }
  async function get(id) {
    const record = await readJson(state(id), null);
    if (!record) throw Error('会议不存在。');
    return record;
  }
  return {
    dir, ensure, get,
    async list() {
      await ensure();
      const files = await readdir(root, { withFileTypes:true });
      const records = await Promise.all(files.filter(file => file.isDirectory() && validId(file.name)).map(file => readJson(state(file.name), null)));
      return records.filter(Boolean).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
    },
    async create(record) { await ensure(); await mkdir(dir(record.id), { mode:0o700 }); await atomicJson(state(record.id),record); return record; },
    change(id, update) { return serialize(id, async () => {
      const data = await get(id);
      await update(data);
      await atomicJson(state(id), data);
      return data;
    }); },
    readSettings: () => readJson(settingsPath, {}),
    writeSettings: value => serialize('settings', async () => { await ensure(); await atomicJson(settingsPath, value); }),
  };
}
