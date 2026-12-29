// Login. Admin = ADMIN_USERNAME / ADMIN_PASSWORD from .env → CRM.
// Insights = INSIGHTS_USERNAME / INSIGHTS_PASSWORD from .env → only the Insights Dashboard.
// Team members and clients get a login (email + password) created by the admin. They can also use
// "Continue with Google": only when that Google account's email is a team member's or client's login here.
import crypto from 'node:crypto';
import { Router } from 'express';
import { isSoftwareAdmin } from './health.js';
import jwt from 'jsonwebtoken';
import { loginLimit } from '../limits.js';
import { config } from '../config.js';
import { POSITIONS, User, checkPassword, hasFullAccess, hashPassword, isIntern, userByEmail } from '../models.js';
import { bountyChangePassword, bountySignIn } from '../bounty.js';

const router = Router();
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
const sign = (payload) => jwt.sign(payload, config.jwtSecret, { expiresIn: config.jwtExpires });
const DUMMY = 'scrypt:00000000000000000000000000000000:' + '0'.repeat(128);

router.post('/login', loginLimit, async (req, res, next) => {
  try {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    if (same(username, config.adminUser) & same(password, config.adminPass)) {
      return res.json({ token: sign({ sub: config.adminUser, role: 'admin' }), user: config.adminUser, role: 'admin' });
    }
    if (config.insightsUser && same(username, config.insightsUser) & same(password, config.insightsPass)) {
      return res.json({ token: sign({ sub: config.insightsUser, role: 'insights' }), user: config.insightsUser, role: 'insights' });
    }
    const user = username.includes('@') ? await userByEmail(username) : null; // main or other email
    let ok = checkPassword(password, user?.passwordHash || DUMMY); // always check, so timing gives nothing away
    // a client whose login is synced with Bounty may have changed the password there: accept it and keep both in step
    if (!ok && user?.active && user.role === 'client' && user.bountyMemberId && password && (await bountySignIn(user.email, password).catch(() => null))) {
      user.passwordHash = hashPassword(password);
      ok = true;
    }
    if (!user || !ok || !user.active) return res.status(401).json({ error: 'Invalid ID or password' });
    user.lastLoginAt = new Date();
    await user.save();
    res.json({ token: sign({ sub: String(user._id), role: user.role }), user: user.name, role: hasFullAccess(user) ? 'admin' : user.role, mustChangePassword: Boolean(user.mustChangePassword) });
  } catch (e) {
    next(e);
  }
});

/* ---------------- Continue with Google (team members and clients) ---------------- */
// the login page asks for this to show the Google button (the client ID is public, not a secret)
router.get('/google', (_req, res) => res.json({ clientId: config.googleClientId || '' }));

// the ID token Google gave the browser is checked with Google; its email must be an active team / client login here
const googleLimit = loginLimit.slice(0, 1); // per-IP cap (the per-ID cap reads a username this call does not send)
router.post('/google', googleLimit, async (req, res, next) => {
  try {
    if (!config.googleClientId) return res.status(503).json({ error: 'Google sign-in is not set up yet' });
    const credential = String(req.body?.credential || '');
    if (!credential || credential.length > 5000) return res.status(400).json({ error: 'Google sign-in failed. Try again.' });
    const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    const g = r.ok ? await r.json() : null;
    const valid =
      g &&
      g.aud === config.googleClientId &&
      ['accounts.google.com', 'https://accounts.google.com'].includes(g.iss) &&
      String(g.email_verified) === 'true' &&
      Number(g.exp) * 1000 > Date.now();
    if (!valid) return res.status(401).json({ error: 'Google sign-in failed. Try again.' });
    const email = String(g.email || '').toLowerCase();
    const user = await userByEmail(email, { role: { $in: ['team', 'client'] } }); // main or other email
    if (!user || !user.active) return res.status(403).json({ error: `${email} is not registered in Geek CRM. Ask the admin to add this email, or sign in with your ID and password.` });
    user.lastLoginAt = new Date();
    await user.save();
    res.json({ token: sign({ sub: String(user._id), role: user.role, via: 'google' }), user: user.name, role: hasFullAccess(user) ? 'admin' : user.role, mustChangePassword: false });
  } catch (e) {
    next(e);
  }
});

// Any logged-in person. Team / client tokens stop working the moment they are deleted or disabled.
export async function requireAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  try {
    const p = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    if (p.sub === config.adminUser && (!p.role || p.role === 'admin')) {
      req.user = p.sub;
      req.role = 'admin';
      return next();
    }
    if (p.role === 'insights' && config.insightsUser && p.sub === config.insightsUser) {
      req.user = p.sub;
      req.role = 'insights';
      return next();
    }
    if (!['team', 'client'].includes(p.role)) throw new Error();
    const user = await User.findById(p.sub).lean();
    if (!user || !user.active || user.role !== p.role) throw new Error();
    req.user = user.name;
    req.role = user.role;
    // signed in with Google: setting a password is optional, and once skipped it is not asked again
    // (an ID + password login still has to replace the password the admin made)
    req.google = p.via === 'google';
    if (req.google && user.passwordSkipped) user.mustChangePassword = false;
    req.account = user;
    // Super Admin / Software Developer / HR: the whole CRM like the admin; their own portal stays an employee's
    if (hasFullAccess(user)) {
      req.full = true;
      if (!/^\/api\/(me|portal)(\/|$|\?)/.test(req.originalUrl)) req.role = 'admin';
    }
    next();
  } catch {
    res.status(401).json({ error: 'Please log in again' });
  }
}

// Only the admin (everything except the team / client portal)
export function requireAdmin(req, res, next) {
  if (req.role !== 'admin') return res.status(403).json({ error: 'Only the admin can do this' });
  next();
}

// HR Intern: only these calls of the admin side - see the contact list, upload a file of fresh leads, and the Team Sheet's link.
// (Google itself lets them edit the sheet: its script shares it with every active team login.)
// Everything else (edit, delete, follow-ups, one person's emails, campaigns, settings ...) stays with the admin.
const INTERN_CALLS = ['GET /api/contacts', 'POST /api/contacts/import', 'GET /api/campaigns/defaults', 'GET /api/sheet-sync'];
export function requireAdminOrIntern(req, res, next) {
  if (req.role === 'admin') return next();
  const call = `${req.method} ${(req.baseUrl + req.path).replace(/\/+$/, '')}`;
  if (!isIntern(req.account) || !INTERN_CALLS.includes(call)) return requireAdmin(req, res, next);
  req.intern = true;
  next();
}

router.get('/me', requireAuth, (req, res) =>
  res.json({
    user: req.user,
    role: req.role,
    email: req.account?.email,
    intern: isIntern(req.account), // HR Intern: Upload leads + Contacts (view only) + Team Sheet, and their own portal
    full: Boolean(req.full), // a team member with the whole CRM (they also have their own portal)
    ops: isSoftwareAdmin(req), // System health (every Geek software's bugs): only the software admin's login
    photo: req.account?.photo || '', // profile photo for the top bar
    tracked: req.account?.role === 'team', // an employee: work tracking keeps running on CRM / Insights pages too
    position: req.account ? POSITIONS.find(([k]) => k === req.account.position)?.[1] || '' : '',
    mustChangePassword: Boolean(req.account?.mustChangePassword),
  })
);

// signed in with Google: skip setting a password (they keep using Google)
router.post('/password/skip', requireAuth, async (req, res, next) => {
  try {
    if (!req.account || !req.google) return res.status(403).json({ error: 'Please set your own password first' });
    await User.updateOne({ _id: req.account._id }, { $set: { passwordSkipped: true } });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

// team members and clients change their own password (the admin password stays in .env)
router.post('/password', loginLimit.slice(0, 1), requireAuth, async (req, res, next) => {
  try {
    if (!req.account) return res.status(400).json({ error: 'This password is set on the server (.env)' }); // the .env admin / Insights logins
    const user = await User.findById(req.account._id);
    if (!checkPassword(String(req.body?.current || ''), user.passwordHash)) return res.status(400).json({ error: 'Current password is wrong' });
    const pw = String(req.body?.password || '');
    if (pw.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
    if (pw === String(req.body?.current || '')) return res.status(400).json({ error: 'Choose a password different from the current one' });
    // the same login on Bounty changes too (clients only)
    const bounty = user.role === 'client' && user.bountyMemberId ? await bountyChangePassword(user.email, String(req.body?.current || ''), pw).catch(() => false) : null;
    user.passwordHash = hashPassword(pw);
    user.mustChangePassword = false;
    await user.save();
    res.json({ ok: true, bounty });
  } catch (e) {
    next(e);
  }
});

export default router;
