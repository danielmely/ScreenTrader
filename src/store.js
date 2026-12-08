// Tiny JSON file store. On Railway, mount a volume and set DATA_DIR to keep data across deploys.
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.DATA_DIR || path.resolve('data');

export function load(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
  } catch {
    return fallback;
  }
}

export function save(name, value) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(path.join(DIR, name), JSON.stringify(value, null, 1));
  } catch (e) {
    console.error(`store: could not save ${name}: ${e.message}`);
  }
}
