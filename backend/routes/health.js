// System health (employee portal): every bug of every Geek software in one list — Bounty, Geek CRM, and more later.
// Read from the shared Issues feed (ops.js). Only the software admin's login (OPS_ADMIN_EMAIL).
// Any logged-in page can also report its own error here (POST /report) — the browser never sees the feed key.
import { Router } from 'express';
import { opsFeed, opsHistory, opsReady, opsResolve, reportError } from '../ops.js';
import { ah, fail, str } from '../utils.js';

const router = Router();
// only the login with this email (Google or ID/password) — .env OPS_ADMIN_EMAIL, comma-separated for more than one
const opsEmails = () => String(process.env.OPS_ADMIN_EMAIL || 'geekymayankonlineventures@gmail.com').toLowerCase().split(',').map((e) => e.trim()).filter(Boolean);
export const isSoftwareAdmin = (req) => [req.account?.email, ...(req.account?.altEmails || [])].some((e) => e && opsEmails().includes(String(e).toLowerCase()));

const only = (req, _res, next) => (isSoftwareAdmin(req) ? next() : next(fail(403, 'Only the software admin can see System health')));
// HR's "Data issues": CRM data problems (a Team Sheet row not saved because of what was typed) — HR only
const isHr = (req) => req.account?.position === 'hr';
const aud = (req) => (String(req.query.audience || req.body?.audience || '') === 'hr' ? 'hr' : 'dev');
const allowed = (req, _res, next) => (aud(req) === 'hr' ? (isHr(req) ? next() : next(fail(403, 'Only HR can see data issues'))) : only(req, _res, next));

router.get('/', allowed, ah(async (req, res) => {
  if (!opsReady()) throw fail(400, 'Geek Link is not set up (BOUNTY_LINK_KEY in the backend .env)');
  const d = await opsFeed({ audience: aud(req), project: str(req.query.project, 40) || null, status: str(req.query.status, 20) || 'open', limit: req.query.limit, q: str(req.query.q, 100) || null });
  res.json(d);
}));

// every time it happened (A to Z)
router.get('/:id/history', allowed, ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw fail(400, 'Bad issue id');
  res.json(await opsHistory(id));
}));

router.post('/:id/resolve', allowed, ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw fail(400, 'Bad issue id');
  res.json(await opsResolve(id, str(req.body?.note, 200), req.user, aud(req)));
}));

// a page error from the CRM / portal (any login)
router.post('/report', (req, res) => {
  const msg = str(req.body?.message, 1500);
  if (msg) reportError('frontend', Object.assign(new Error(msg), { stack: str(req.body?.stack, 1500) || msg }), {
    page: str(req.body?.page, 300), who: req.user, role: req.role, browser: str(req.headers['user-agent'], 160),
  });
  res.json({ ok: true });
});

export default router;
