// Where uploaded files live: Cloudflare R2 (the "bounty" bucket, under crm/), or the server disk when R2 is not set
// up (local development). Every upload, download and delete in the CRM goes through here.
//  - R2: .env R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET (and R2_PREFIX, default "crm/")
//  - nothing is public: files are read here and sent by the CRM after its own login / permission check
//  - reading tries R2 first, then the disk (files saved before the move to R2 still open)
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AwsClient } from 'aws4fetch';

const here = path.dirname(fileURLToPath(import.meta.url));
export const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(here, 'uploads'));

const env = () => ({
  account: String(process.env.R2_ACCOUNT_ID || '').trim(),
  key: String(process.env.R2_ACCESS_KEY_ID || '').trim(),
  secret: String(process.env.R2_SECRET_ACCESS_KEY || '').trim(),
  bucket: String(process.env.R2_BUCKET || '').trim(),
  prefix: String(process.env.R2_PREFIX ?? 'crm/').trim().replace(/^\/+/, ''),
  endpoint: String(process.env.R2_ENDPOINT || '').trim().replace(/\/+$/, ''), // only for tests (an S3 stand-in)
});
export const r2Ready = () => {
  const e = env();
  return Boolean(e.account || e.endpoint) && Boolean(e.key && e.secret && e.bucket);
};
let client = null;
let clientFor = '';
function r2() {
  const e = env();
  const sig = `${e.key}|${e.secret}`;
  if (!client || clientFor !== sig) {
    client = new AwsClient({ accessKeyId: e.key, secretAccessKey: e.secret, service: 's3', region: 'auto' });
    clientFor = sig;
  }
  return client;
}
// "files/abc.pdf" → https://<account>.r2.cloudflarestorage.com/<bucket>/crm/files/abc.pdf
const url = (key) => {
  const e = env();
  const base = e.endpoint || `https://${e.account}.r2.cloudflarestorage.com`;
  return `${base}/${encodeURIComponent(e.bucket)}/${`${e.prefix}${key}`.split('/').map(encodeURIComponent).join('/')}`;
};
// the old disk layout: files at the top of UPLOAD_DIR, newsletter media in UPLOAD_DIR/newsletter
const diskPath = (key) => {
  const [dir, name] = key.split('/');
  return dir === 'newsletter' ? path.join(UPLOAD_DIR, 'newsletter', path.basename(name)) : path.join(UPLOAD_DIR, path.basename(name));
};

/** "files/<stored>" or "newsletter/<file>" — only these folders, only plain file names */
function cleanKey(key) {
  const [dir, ...rest] = String(key || '').split('/');
  const name = path.basename(rest.join('/'));
  if (!['files', 'newsletter'].includes(dir) || !name || name.startsWith('.')) throw new Error(`Bad storage key: ${key}`);
  return `${dir}/${name}`;
}
async function call(method, key, body, type) {
  let last;
  for (let i = 1; i <= 3; i++) {
    try {
      const r = await r2().fetch(url(key), { method, body, headers: type ? { 'content-type': type } : undefined, signal: AbortSignal.timeout(method === 'PUT' ? 120000 : 60000) });
      if (r.status >= 500) throw Object.assign(new Error(`R2 ${method} ${r.status}`), { retry: true });
      return r;
    } catch (e) {
      last = e;
      if (i < 3) await new Promise((res) => setTimeout(res, 300 * i));
    }
  }
  throw last;
}

/** save a file; returns where it went ('r2' | 'disk') */
export async function putFile(key, buf, type = 'application/octet-stream') {
  key = cleanKey(key);
  if (r2Ready()) {
    const r = await call('PUT', key, buf, type);
    if (!r.ok) throw Object.assign(new Error(`Could not save the file to storage (R2 ${r.status}): ${(await r.text()).slice(0, 200)}`), { status: 502 });
    return 'r2';
  }
  const p = diskPath(key);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, buf);
  return 'disk';
}

/** a file's bytes, or null when it is nowhere */
export async function getFile(key) {
  key = cleanKey(key);
  if (r2Ready()) {
    const r = await call('GET', key);
    if (r.ok) return Buffer.from(await r.arrayBuffer());
    if (r.status !== 404) throw Object.assign(new Error(`Could not read the file from storage (R2 ${r.status})`), { status: 502 });
  }
  try {
    return await fs.readFile(diskPath(key)); // saved before R2, or R2 not set up
  } catch {
    return null;
  }
}

/** delete a file everywhere it may be (R2 and the old disk copy) */
export async function deleteFile(key) {
  key = cleanKey(key);
  if (r2Ready()) await call('DELETE', key).catch(() => {});
  await fs.rm(diskPath(key), { force: true }).catch(() => {});
}

/** is it in R2 already, with this size? (used when moving old disk files) */
export async function r2Size(key) {
  key = cleanKey(key);
  const r = await call('HEAD', key);
  return r.ok ? Number(r.headers.get('content-length') || 0) : null;
}

/**
 * photos are made lighter before they are saved (no visible change): at most 2400 px on the long side, JPG at good
 * quality, PNG / WebP re-packed. Kept as they are when that does not make them smaller, or when they cannot be read
 * (e.g. HEIC from an iPhone).
 */
export async function lighterImage(buf, name) {
  const ext = String(path.extname(name || '')).slice(1).toLowerCase();
  if (!/^(jpe?g|png|webp)$/.test(ext) || buf.length < 150 * 1024) return buf;
  try {
    const sharp = (await import('sharp')).default;
    let img = sharp(buf, { failOn: 'none' }).rotate(); // keep the photo the right way up
    const meta = await img.metadata();
    if ((meta.width || 0) > 2400 || (meta.height || 0) > 2400) img = img.resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true });
    const out = ext === 'png' ? await img.png({ compressionLevel: 9, palette: false }).toBuffer() : ext === 'webp' ? await img.webp({ quality: 85 }).toBuffer() : await img.jpeg({ quality: 85, mozjpeg: true }).toBuffer();
    return out.length < buf.length ? out : buf;
  } catch {
    return buf;
  }
}

/** for the System health / settings line */
export const storageInfo = () => ({ where: r2Ready() ? 'Cloudflare R2' : 'server disk', bucket: r2Ready() ? env().bucket : null, prefix: r2Ready() ? env().prefix : null });
