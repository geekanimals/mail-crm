// Copy the files saved on the server disk (before R2) to Cloudflare R2: node scripts/move-files-to-r2.js
//  - every copy is checked (size, and the MD5 R2 reports back); nothing on the disk is deleted
//  - safe to run again: files already in R2 with the same size are skipped
//  - needs the R2_* values in backend/.env
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AwsClient } from 'aws4fetch';
import { UPLOAD_DIR, putFile, r2Ready, r2Size } from '../storage.js';

if (!r2Ready()) {
  console.log('[r2-move] R2 is not set up in backend/.env (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET) — nothing copied.');
  process.exit(0);
}

const TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', gz: 'application/gzip', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv', txt: 'text/plain', zip: 'application/zip' };
const list = async (dir) => (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((d) => d.isFile() && !d.name.startsWith('.')).map((d) => d.name);

const jobs = [...(await list(UPLOAD_DIR)).map((n) => ['files', n]), ...(await list(path.join(UPLOAD_DIR, 'newsletter'))).map((n) => ['newsletter', n])];
const others = (await fs.readdir(UPLOAD_DIR, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && d.name !== 'newsletter').map((d) => d.name);
console.log(`[r2-move] ${jobs.length} files in ${UPLOAD_DIR}${others.length ? ` (other folders not copied: ${others.join(', ')})` : ''}`);

const e = process.env;
const client = new AwsClient({ accessKeyId: e.R2_ACCESS_KEY_ID.trim(), secretAccessKey: e.R2_SECRET_ACCESS_KEY.trim(), service: 's3', region: 'auto' });
const base = (e.R2_ENDPOINT || `https://${e.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com`).replace(/\/+$/, '');
const prefix = String(e.R2_PREFIX ?? 'crm/').trim().replace(/^\/+/, '');
const etag = async (key) => {
  const r = await client.fetch(`${base}/${encodeURIComponent(e.R2_BUCKET.trim())}/${`${prefix}${key}`.split('/').map(encodeURIComponent).join('/')}`, { method: 'HEAD' });
  return r.ok ? String(r.headers.get('etag') || '').replace(/"/g, '') : '';
};

let copied = 0;
let skipped = 0;
let failed = 0;
for (const [dir, name] of jobs) {
  const key = `${dir}/${name}`;
  const file = dir === 'files' ? path.join(UPLOAD_DIR, name) : path.join(UPLOAD_DIR, 'newsletter', name);
  try {
    const buf = await fs.readFile(file);
    if ((await r2Size(key)) === buf.length) {
      skipped++;
      continue;
    }
    await putFile(key, buf, TYPES[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream');
    const md5 = crypto.createHash('md5').update(buf).digest('hex');
    const [size, tag] = [await r2Size(key), await etag(key)];
    if (size !== buf.length || (tag && tag !== md5)) throw new Error(`check failed (size ${size} / ${buf.length}, md5 ${tag} / ${md5})`);
    copied++;
    if (copied % 50 === 0) console.log(`[r2-move] … ${copied} copied`);
  } catch (err) {
    failed++;
    console.log(`[r2-move] FAILED ${key}: ${err.message}`);
  }
}
console.log(`[r2-move] done: ${copied} copied and checked, ${skipped} already in R2, ${failed} failed. The disk copies are kept.`);
process.exit(failed ? 1 : 0);
