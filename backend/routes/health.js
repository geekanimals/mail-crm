// System health (employee portal): every bug of every Geek software in one list — Bounty, Geek CRM, and more later.
// Read from the shared Issues feed (ops.js). Only the software admin: the CRM admin login, Software Developer, Super Admin.
// Any logged-in page can also report its own error here (POST /report) — the browser never sees the feed key.
import { Router } from 'express';
import { config } from '../config.js';
import { opsFeed, opsReady, opsResolve, reportError } from '../ops.js';
import { ah, fail, str } from '../utils.js';

const router = Router();
export const isSoftwareAdmin = (req) =>
  (req.user === config.adminUser && !req.account) || ['software_developer', 'super_admin'].includes(req.account?.position);

const only = (req, _res, next) => (isSoftwareAdmin(req) ? next() : next(fail(403, 'Only the software admin can see System health')));

router.get('/', only, ah(async (req, res) => {
  if (!opsReady()) throw fail(400, 'Issues feed is not set up (OPS_FEED_KEY in the backend .env)');
  const d = await opsFeed({ project: str(req.query.project, 40) || null, status: str(req.query.status, 20) || 'open', limit: req.query.limit, q: str(req.query.q, 100) || null });
  res.json(d);
}));

router.post('/:id/resolve', only, ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw fail(400, 'Bad issue id');
  res.json(await opsResolve(id, str(req.body?.note, 200), req.user));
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
