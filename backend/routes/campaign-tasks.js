// Campaign tasks (Bounty autopilot) inside the employee portal — over Geek Link.
//  • every employee: the campaign steps Bounty needs them to finish today (matched by their login email)
//  • software admin + HR: complaints — tasks still not done 2 days after the deadline, with the full history
import { Router } from 'express';
import { link, linkReady } from '../bounty-link.js';
import { isSoftwareAdmin } from './health.js';
import { emailsOf } from '../models.js';
import { ah, fail, str } from '../utils.js';

const router = Router();
const canSeeComplaints = (req) => isSoftwareAdmin(req) || req.account?.position === 'hr';
const ready = () => { if (!linkReady()) throw fail(400, 'Geek Link is not set up (BOUNTY_LINK_KEY in the backend .env)'); };

router.get('/mine', ah(async (req, res) => {
  ready();
  const emails = emailsOf(req.account); // main + other emails: the same person on Bounty
  if (!emails.length) return res.json({ scope: 'none', open: 0, mine: 0, items: [], complaints: [] });
  const state = ['open', 'done'].includes(req.query.state) ? req.query.state : 'open';
  const d = await link('tasks_for', { email: emails[0], emails, state, limit: 200 });
  res.json({ ...d, complaintsAllowed: canSeeComplaints(req) });
}));

router.get('/complaints', ah(async (req, res) => {
  if (!canSeeComplaints(req)) throw fail(403, 'Only HR and the software admin can see complaints');
  ready();
  const state = ['open', 'resolved', 'all'].includes(req.query.state) ? req.query.state : 'open';
  res.json(await link('tasks_complaints', { state }));
}));

router.post('/complaints/:id/resolve', ah(async (req, res) => {
  if (!canSeeComplaints(req)) throw fail(403, 'Only HR and the software admin can close complaints');
  ready();
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw fail(400, 'Bad complaint id');
  res.json(await link('tasks_complaint_resolve', { id, by: req.user || req.account?.email, note: str(req.body?.note, 300) }));
}));

export default router;
