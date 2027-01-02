// Meetings (admin): list, new (now / scheduled), change, cancel, done + the Google Calendar connection.
import { Router } from 'express';
import { User } from '../models.js';
import { CalMeeting, invite, peopleFrom, syncTasks, view, whenFrom } from '../meetings.js';
import * as gcal from '../google-calendar.js';
import { config } from '../config.js';
import { ah, checkId, fail, str } from '../utils.js';

export const router = Router();

const MINS = [15, 30, 45, 60, 90, 120];
const fromBody = async (b = {}) => {
  const title = str(b.title, 200);
  if (!title) throw fail(400, 'Write what the meeting is about');
  const people = await peopleFrom(b.people || {});
  if (!people.length) throw fail(400, 'Add at least one person');
  return {
    title,
    at: whenFrom(b),
    mins: MINS.includes(Number(b.mins)) ? Number(b.mins) : 30,
    agenda: str(b.agenda, 3000),
    place: str(b.place, 300),
    meet: b.meet !== false,
    link: b.meet === false ? str(b.link, 500) : undefined,
    people,
  };
};

router.get(
  '/',
  ah(async (req, res) => {
    const past = req.query.when === 'past';
    const start = new Date(Date.now() - 3 * 3600000); // a meeting that started a little while ago still shows as upcoming
    const list = await CalMeeting.find(past ? { $or: [{ at: { $lt: start } }, { status: { $ne: 'set' } }] } : { at: { $gte: start }, status: 'set' })
      .sort({ at: past ? -1 : 1 }).limit(200).lean();
    res.json({ meetings: list.map(view), google: await gcal.status() });
  })
);

// the people to pick: everyone on the team (leads / contacts are searched with /api/contacts?q=)
router.get(
  '/team',
  ah(async (_req, res) => {
    const team = await User.find({ role: 'team', active: { $ne: false } }).select('name email position title').sort({ name: 1 }).lean();
    res.json({ team: team.map((u) => ({ _id: u._id, name: u.name, email: u.email, title: u.title || u.position || '' })) });
  })
);

router.post(
  '/',
  ah(async (req, res) => {
    const m = new CalMeeting({ ...(await fromBody(req.body)), by: req.user, log: [{ at: new Date(), text: 'Made', by: req.user }] });
    const r = await invite(m, 'new');
    res.status(201).json({ meeting: view(r.meeting), warning: r.warning });
  })
);

router.put(
  '/:id',
  ah(async (req, res) => {
    const m = await CalMeeting.findById(checkId(req.params.id));
    if (!m || m.status === 'cancelled') throw fail(404, 'Meeting not found');
    const b = await fromBody(req.body);
    const before = m.at;
    const moved = +m.at !== +b.at;
    Object.assign(m, { ...b, link: b.meet ? m.link : b.link });
    m.log.push({ at: new Date(), text: moved ? 'Time changed' : 'Changed', by: req.user });
    const r = await invite(m, 'update', moved ? before : null);
    res.json({ meeting: view(r.meeting), warning: r.warning });
  })
);

router.post(
  '/:id/cancel',
  ah(async (req, res) => {
    const m = await CalMeeting.findById(checkId(req.params.id));
    if (!m) throw fail(404, 'Meeting not found');
    if (m.status === 'cancelled') return res.json({ meeting: view(m) });
    m.status = 'cancelled';
    m.log.push({ at: new Date(), text: 'Cancelled', by: req.user });
    const r = await invite(m, 'cancel');
    res.json({ meeting: view(r.meeting), warning: r.warning });
  })
);

router.post(
  '/:id/done',
  ah(async (req, res) => {
    const m = await CalMeeting.findById(checkId(req.params.id));
    if (!m || m.status === 'cancelled') throw fail(404, 'Meeting not found');
    m.status = 'done';
    m.log.push({ at: new Date(), text: 'Marked done', by: req.user });
    await m.save();
    await syncTasks(m, 'done');
    res.json({ meeting: view(m) });
  })
);

/* ---- Google Calendar connection ---- */
router.post(
  '/google/connect',
  ah(async (req, res) => {
    if (!gcal.configured()) throw fail(400, 'Add GOOGLE_CLIENT_SECRET to the server settings first (see the steps)');
    res.json({ url: gcal.connectUrl(req.user) });
  })
);
router.post('/google/disconnect', ah(async (_req, res) => { await gcal.disconnect(); res.json(await gcal.status()); }));

/* ---- public: Google sends the account owner back here after "Allow" ---- */
export const callback = Router();
callback.get(
  '/callback',
  ah(async (req, res) => {
    const to = `${config.frontendUrls[0]}/meetings`;
    if (req.query.error) return res.redirect(`${to}?calendar=error&why=${encodeURIComponent(String(req.query.error))}`);
    try {
      const email = await gcal.finishConnect(req.query.code, req.query.state);
      res.redirect(`${to}?calendar=connected&email=${encodeURIComponent(email)}`);
    } catch (e) {
      res.redirect(`${to}?calendar=error&why=${encodeURIComponent(e.message)}`);
    }
  })
);

/* ---- an employee's own meetings (portal Home) ---- */
export async function mine(userId) {
  const from = new Date(Date.now() - 3 * 3600000);
  const list = await CalMeeting.find({ 'people.user': userId, status: 'set', at: { $gte: from, $lte: new Date(Date.now() + 7 * 86400000) } }).sort({ at: 1 }).limit(20).lean();
  return list.map((m) => ({ _id: m._id, title: m.title, at: m.at, mins: m.mins, link: m.link || '', place: m.place || '', agenda: m.agenda || '', with: m.people.filter((p) => String(p.user) !== String(userId)).map((p) => p.name || p.email) }));
}
