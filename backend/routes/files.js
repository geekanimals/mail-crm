// Files for the employee portal (reports, target sheets, documents).
// Upload: POST { name, type, data (base64), for? } -> saved in Cloudflare R2 (storage.js; the server disk when R2 is not set up), max 10 MB.
// Read:   GET /:id -> only the admin or the employee the file belongs to.
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import path from 'node:path';
import { Router } from 'express';
import mongoose from 'mongoose';
import { HrFile, HrTask } from '../hr-models.js';
import { User } from '../models.js';
import { ah, checkId, fail, str } from '../utils.js';
import { UPLOAD_DIR, deleteFile, getFile, lighterImage, putFile } from '../storage.js';

const router = Router();
export { UPLOAD_DIR }; // the old disk folder (files from before R2 are read from there)
const MAX = 10 * 1024 * 1024;
const OK_EXT = /\.(pdf|png|jpe?g|webp|gif|heic|docx?|xlsx?|csv|pptx?|txt|zip)$/i;

/** the employee a request may act for: themselves, or anyone (admin) */
async function ownerFor(req, wanted, deal, idea, company) {
  // a company document from the convert checklist (GST certificate, brief, estimate): admin only
  if (company) {
    if (req.role !== 'admin') throw fail(403, 'Only the admin can add company documents');
    const c = mongoose.isValidObjectId(company) ? await mongoose.model('Company').findById(company).select('_id').lean() : null;
    if (!c) throw fail(400, 'Company not found');
    return c._id;
  }
  // an Idea Bucket attachment: the person who sent the idea, or the admin
  if (idea) {
    const i = mongoose.isValidObjectId(idea) ? await mongoose.model('Idea').findById(idea).select('author').lean() : null;
    if (!i) throw fail(400, 'Idea not found');
    const { who } = await import('./ideas.js');
    if (req.role === 'admin' || i.author?.key === who(req).key) return i._id;
    throw fail(403, 'Only the person who sent the idea can attach files');
  }
  // a deal document (estimate, PO, invoice, report): the admin, or an employee with a task on that deal
  if (deal) {
    const d = mongoose.isValidObjectId(deal) ? await mongoose.model('Deal').findById(deal).select('_id').lean() : null;
    if (!d) throw fail(400, 'Deal not found');
    if (req.role === 'admin' || (req.role === 'team' && (await HrTask.exists({ deal: d._id, user: req.account._id })))) return d._id;
    throw fail(403, 'You cannot upload files for this deal');
  }
  if (req.role === 'team') return req.account._id;
  // full-access people (HR, Software Developer) are admins here but also employees: their own portal files (selfies) are theirs
  if (!wanted && req.account?.role === 'team') return req.account._id;
  if (req.role === 'admin' && mongoose.isValidObjectId(wanted) && (await User.exists({ _id: wanted, role: 'team' }))) return wanted;
  throw fail(req.role === 'admin' ? 400 : 403, req.role === 'admin' ? 'Choose the employee this file is for' : 'You cannot upload files');
}

/** admin: all. employee: their own files, and files of deals they work on. client: their deal's shared documents */
async function mayRead(req, f) {
  if (req.role === 'admin') return true;
  const idea = await mongoose.model('Idea').findById(f.owner).select('author').lean().catch(() => null);
  if (idea) return (await import('./ideas.js')).canSee(req, idea);
  if (req.role === 'team' && String(f.owner) === String(req.account._id)) return true;
  if (req.role === 'team' && (await (await import('./website-leads.js')).teamMayReadLeadFile(req, f.owner))) return true; // resume of a form they handle
  const deal = await mongoose.model('Deal').findById(f.owner).select('company documents.file.id documents.emailedAt').lean().catch(() => null);
  if (!deal) return false;
  if (req.role === 'team') return Boolean(await HrTask.exists({ deal: deal._id, user: req.account._id }));
  if (req.role === 'client') return String(deal.company) === String(req.account.companyId) && deal.documents.some((d) => d.file?.id === String(f._id) && d.emailedAt);
  return false;
}

router.post(
  '/',
  ah(async (req, res) => {
    const owner = await ownerFor(req, req.body?.for, req.body?.deal, req.body?.idea, req.body?.company);
    const name = str(req.body?.name, 200).replace(/[\\/]/g, '_') || 'file';
    if (!OK_EXT.test(name)) throw fail(400, 'This file type is not allowed (use PDF, image, Word, Excel, PowerPoint, CSV, TXT or ZIP)');
    const data = str(req.body?.data, 15 * 1024 * 1024).replace(/^data:[^,]*,/, '');
    let buf = Buffer.from(data, 'base64');
    if (!buf.length) throw fail(400, 'The file is empty');
    if (buf.length > MAX) throw fail(400, 'The file is bigger than 10 MB');
    buf = await lighterImage(buf, name); // photos: lighter, no visible change
    const stored = `${crypto.randomBytes(16).toString('hex')}${path.extname(name).toLowerCase()}`;
    const type = str(req.body?.type, 100) || 'application/octet-stream';
    await putFile(`files/${stored}`, buf, type);
    const f = await HrFile.create({ owner, name, type, size: buf.length, path: stored, uploadedBy: req.user });
    res.status(201).json({ id: f._id, name: f.name, size: f.size, type: f.type });
  })
);

router.get(
  '/:id',
  ah(async (req, res) => {
    const f = await HrFile.findById(checkId(req.params.id)).lean();
    if (!f || !(await mayRead(req, f))) throw fail(404, 'File not found');
    let buf = await getFile(`files/${path.basename(f.path)}`);
    if (!buf) throw fail(404, 'File is missing on the server');
    if (f.path.endsWith('.gz')) buf = zlib.gunzipSync(buf); // kept compressed (website resumes)
    res.setHeader('Content-Type', f.type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(f.name)}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(buf);
  })
);

/** a profile photo: must be an image file that belongs to this employee. Returns its id, or '' to remove. */
export async function photoFor(value, owner) {
  if (value === '' || value === null) return '';
  if (!mongoose.isValidObjectId(value)) throw fail(400, 'Upload the photo first');
  const f = await HrFile.findOne({ _id: value, owner }).lean();
  if (!f || !/^image\//.test(f.type || '') || !/\.(png|jpe?g|webp|gif|heic)$/i.test(f.name || '')) throw fail(400, 'The photo must be an image (JPG, PNG or WEBP)');
  if (f.size > 5 * 1024 * 1024) throw fail(400, 'The photo must be smaller than 5 MB');
  return String(f._id);
}

/** delete a stored file (record + the file in R2 / on disk) */
export async function removeFile(idv) {
  if (!mongoose.isValidObjectId(idv)) return;
  const f = await HrFile.findByIdAndDelete(idv).lean();
  if (f) await deleteFile(`files/${path.basename(f.path)}`);
}

/** turn [{id}] / [id] from a request into stored file refs the person may use */
export async function fileRefs(list, owner) {
  const ids = (Array.isArray(list) ? list : []).map((x) => (typeof x === 'object' ? x?.id : x)).filter((x) => mongoose.isValidObjectId(x)).slice(0, 20);
  if (!ids.length) return [];
  const files = await HrFile.find({ _id: { $in: ids }, owner }).lean();
  return files.map((f) => ({ id: f._id, name: f.name, size: f.size, type: f.type }));
}

export default router;
