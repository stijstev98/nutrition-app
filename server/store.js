import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const ID = /^[0-9a-f-]{36}$/;

/** One JSON file per label. Plenty for a household, and easy to back up. */
export function createStore(dir) {
  const labels = path.join(dir, 'labels');
  const file = (id) => path.join(labels, `${id}.json`);

  return {
    async get(id) {
      if (!ID.test(id)) return null;
      try {
        return JSON.parse(await readFile(file(id), 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async put(record) {
      if (!ID.test(record.id)) throw new Error('Invalid label id');
      await mkdir(labels, { recursive: true });
      const temp = `${file(record.id)}.${randomBytes(4).toString('hex')}.tmp`;
      await writeFile(temp, JSON.stringify(record));
      await rename(temp, file(record.id));
      return record;
    },
    async remove(id) {
      if (ID.test(id)) await rm(file(id), { force: true });
    },
    async list() {
      const names = await readdir(labels).catch(() => []);
      const records = await Promise.all(
        names.filter((n) => n.endsWith('.json')).map((n) =>
          this.get(n.slice(0, -5)).catch((error) => {
            console.error(`Skipping unreadable label ${n}: ${error.message}`);
            return null;
          })),
      );
      return records.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
  };
}

/** The signing secret is generated on first start and kept with the data. */
export function loadSecret(dir) {
  const file = path.join(dir, 'session-secret');
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return readFileSync(file, 'utf8').trim();
}
