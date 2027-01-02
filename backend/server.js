// Geek CRM backend - start with: npm run dev   (port from .env, default 5001)
import express from 'express';

// one failed background job (mail server timeout etc.) is logged, never takes the whole API down
process.on('unhandledRejection', (e) => {
  console.warn('[warn] unhandled:', e?.code || e?.message || e);
  reportError('background', e instanceof Error ? e : String(e?.code || e?.message || e), { kind: 'unhandledRejection' });
});
import cors from 'cors';
import { closeDataIssue, hookConsole, looksLikeBug, reportDataIssue, reportError } from './ops.js';
import healthRoutes from './routes/health.js';
import campaignTaskRoutes from './routes/campaign-tasks.js';
import helmet from 'helmet';
import mongoose from 'mongoose';
import { router as vendorRoutes, publicRouter as vendorPublic } from './routes/vendors.js';
import { router as meetingRoutes, callback as googleCalendarCallback } from './routes/meetings.js';
import { router as calendarRoutes, sheetRouter as calendarSheet } from './routes/calendar.js';
import { apiLimit, heavyLimit, publicLimit, testEmailLimit, websiteLeadLimit } from './limits.js';
import { config, checkConfig } from './config.js';
import { startWorker } from './worker.js';
import { startPositionSync } from './position-sync.js';
import authRoutes, { requireAdmin, requireAdminOrIntern, requireAuth } from './routes/auth.js';
import teamRoutes from './routes/team.js';
import portalRoutes from './routes/portal.js';
import contactRoutes from './routes/contacts.js';
import campaignRoutes from './routes/campaigns.js';
import dashboardRoutes from './routes/dashboard.js';
import actionRoutes from './routes/actions.js';
import publicRoutes from './routes/public.js';
import companyRoutes from './routes/companies.js';
import hrRoutes from './routes/hr.js';
import checklistRoutes from './routes/checklists.js';
import onboardingRoutes, { publicRouter as onboardingPublic } from './routes/onboarding.js';
import { startOnboardingTimer } from './onboarding.js';
import meRoutes from './routes/me.js';
import fileRoutes from './routes/files.js';
import dealRoutes from './routes/deals.js';
import ideaRoutes from './routes/ideas.js';
import columnRoutes from './routes/columns.js';
import newsletterRoutes from './routes/newsletter.js';
import newsletterPublic from './routes/newsletter-public.js';
import documentRoutes from './routes/documents.js';
import importRunRoutes from './routes/import-runs.js';
import sheetSyncRoutes, { status as sheetSyncStatus } from './routes/sheet-sync.js';
import linkedinRoutes from './routes/linkedin.js';
import agreementPublic from './routes/agreement-public.js';
import { admin as websiteLeadRoutes, hook as websiteLeadHook } from './routes/website-leads.js';
import insightsRoutes, { ensureDefaultAccounts, insightsOAuthRoutes, startMetaTimer } from './insights/index.js';
import { Company, Contact, Notification, Reply, getSetting, setSetting } from './models.js';

checkConfig();
hookConsole(); // every logged error → the Issues feed (System health page)

const app = express();
app.set('trust proxy', config.trustProxy);
app.set('query parser', 'simple'); // query values are always plain strings
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' }, // tracking pixel is loaded by email apps
    contentSecurityPolicy: config.isProd ? undefined : { directives: { upgradeInsecureRequests: null } },
  })
);

// email links (unsubscribe / tracking) - public
app.use(['/u', '/t'], publicLimit);
app.use(publicRoutes);
app.use('/api/public/nl', newsletterPublic); // newsletter photos, videos, open pixel, click links (email apps load these)
app.get('/health', (_req, res) => res.json({ ok: true }));

// API - only the frontend URL from .env may call it
app.use(
  '/api',
  cors({ origin: (o, cb) => cb(null, !o || config.frontendUrls.includes(o.replace(/\/$/, ''))) }),
  apiLimit,
  express.json({ limit: '15mb' })
);
// strip "$" keys from request bodies (NoSQL injection guard)
const clean = (o) => {
  if (o && typeof o === 'object') for (const k of Object.keys(o)) k.startsWith('$') || k.includes('.') ? delete o[k] : clean(o[k]);
};
app.use('/api', (req, _res, next) => (clean(req.body), next()));
// work done by a person (work-from-home dashboard): every change they save, counted per day; attendance itself is not work
const NOT_WORK = /^\/api\/(me\/(ping|bye|blocked|presence|check-in|check-out|break|move|away|plan|address|tracking|work-place|attendance\/(request|resume|[^/]+\/flags))|auth|files|columns|health\/report|public|hr\/proof|hr\/live)/;
const lastWork = new Map();
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'OPTIONS') return next();
  res.on('finish', () => {
    try {
      const email = String(req.account?.email || '').toLowerCase();
      if (!email || res.statusCode >= 400 || NOT_WORK.test(req.originalUrl)) return;
      const what = `${req.method} ${req.originalUrl.split('?')[0].replace(/[a-f0-9]{24}/g, ':id')}`.slice(0, 120);
      const k = `${email}|${what}`;
      if (Date.now() - (lastWork.get(k) || 0) < 20000) return; // the same save repeated within 20 s counts once
      lastWork.set(k, Date.now());
      if (lastWork.size > 5000) lastWork.clear();
      import('./hr-models.js').then(({ WorkEvent }) => WorkEvent.create({ email, name: req.account?.name || '', day: new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone || 'Asia/Kolkata' }).format(new Date()), what }).catch(() => {}));
    } catch {
      /* never block a request */
    }
  });
  next();
});

// stricter limits for heavy / email-sending actions
const heavyWrites = (req, res, next) => (req.method === 'GET' ? next() : heavyLimit(req, res, next)); // checking progress is not limited
app.use(['/api/files', '/api/contacts/import', '/api/contacts/import-continue', '/api/companies/import/google', '/api/settings/run', '/api/settings/test-smtp', '/api/replies/check', '/api/campaigns/:id/start', '/api/insights/uploads', '/api/newsletter/media'], heavyWrites);
app.use('/api/settings/test-email', testEmailLimit);

// System health: every change from the Team Sheet the CRM could not take (and every sheet sync error) → the Issues feed
app.use('/api/public/sheet-sync', (req, res, next) => {
  const send = res.json.bind(res);
  res.json = (body) => {
    try {
      const tab = String(req.body?.tab || '');
      if (res.statusCode >= 400) reportError('crm-sheet', `Team Sheet sync failed (${res.statusCode}): ${body?.error || 'error'}`, { call: `${req.method} ${req.originalUrl.split('?')[0]}`, tab });
      for (const x of Array.isArray(body?.results) ? body.results : []) {
        const why = x.skip || (x.note && x.bad?.length ? x.note : '');
        const row = x.key || x.id || null;
        const key = row ? `sheet:${tab}:${row}` : '';
        if (!why) { closeDataIssue(key); continue; } // the row saved fine → its data issue (if any) is done
        const text = `Team Sheet "${tab}" row ${row || '?'} not saved: ${why}`;
        const det = { tab, row, columns: x.bad || null, kind: x.skip ? 'refused' : 'partly saved' };
        // a real error is a bug (System health); something typed wrong / missing is data (HR portal)
        if (looksLikeBug(why) || !key) reportError('crm-sheet', text, det);
        else reportDataIssue(key, `Team Sheet — ${tab} row ${row} not saved`, text, det);
      }
    } catch {
      /* never block the sheet */
    }
    return send(body);
  };
  next();
});
app.use('/api/public/sheet-sync', sheetSyncRoutes); // the team's Google Sheet (its script, with the shared secret)
app.use('/api/public/website-lead', websiteLeadLimit, websiteLeadHook); // the website's client form (shared secret, no login)
app.use('/api/public/onboarding', publicLimit, onboardingPublic); // the onboarding Google Form's script (shared secret) + the set-password link
app.use('/api/public/agreement', publicLimit, agreementPublic); // the client's "Review & accept" link (no login)
app.use('/api/google-calendar', publicLimit, googleCalendarCallback); // Google sends HR ma'am back here after allowing the calendar
app.use('/api/public/calendar-sync', calendarSheet); // the calendar Google Sheet's script (shared secret)
app.use('/api/public/vendor-form', publicLimit, vendorPublic); // a vendor's joining form (the link's token, no login)
app.use('/api/auth', authRoutes);
app.use('/api/portal', requireAuth, portalRoutes); // team members + clients
app.use('/api/me', requireAuth, meRoutes); // employee portal (team members)
app.use('/api/files', requireAuth, fileRoutes); // HR files: the admin, or the employee they belong to
app.use('/api/columns', requireAuth, columnRoutes); // the tick chips above every table: each login's own choice
app.use('/api/campaign-tasks', requireAuth, campaignTaskRoutes); // Bounty autopilot: my campaign tasks + complaints (HR / software admin)
app.use('/api/health', requireAuth, healthRoutes); // System health: every software's bugs (software admin) + page errors from any login
app.use('/api/ideas', requireAuth, ideaRoutes); // Idea Bucket: every login (who sees what is checked inside)
app.use('/api/deals', requireAuth, dealRoutes);
app.use('/api/actions', requireAuth, actionRoutes); // Needs you: admin all, employees their meeting questions (checked inside) // client work after an account: admin + the employees on it
app.use('/api/insights-oauth', insightsOAuthRoutes); // public: Meta sends people back here after Facebook / Instagram login
app.use('/api/insights', requireAuth, insightsRoutes); // Insights Dashboard: admin + Insights logins (checked inside)
const admin = [requireAuth, requireAdmin]; // everything else: admin only
const adminOrIntern = [requireAuth, requireAdminOrIntern]; // admin, or an HR Intern for the few calls they need
app.use('/api/contacts', ...adminOrIntern, contactRoutes);
app.use('/api/campaigns', ...adminOrIntern, campaignRoutes);
app.use('/api/companies', ...admin, companyRoutes);
app.use('/api/team', ...admin, teamRoutes);
app.use('/api/hr/onboarding', ...admin, onboardingRoutes); // joining & exit flow (joinees, emails, letters)
app.use('/api/hr/checklists', ...admin, checklistRoutes); // joining & exit checklists (HR side)
app.use('/api/hr/calendar', ...admin, calendarRoutes); // the company calendar: holidays, birthdays, UN / Geek days, posting tasks
app.use('/api/hr', ...admin, hrRoutes);
app.use('/api/vendors', ...admin, vendorRoutes);
app.use('/api/meetings', ...admin, meetingRoutes); // meetings made in the CRM (Google Calendar + Meet when connected) // vendors (printer, courier …) + their joining email and form templates
app.use('/api/newsletter', ...admin, newsletterRoutes);
app.use('/api/linkedin', ...admin, linkedinRoutes); // LinkedIn follow-ups board
app.use('/api/documents', ...admin, documentRoutes);
app.use('/api/sheet-sync', ...adminOrIntern, sheetSyncStatus); // when the Google Sheet last synced
app.use('/api/import-runs', ...admin, importRunRoutes); // data imports with undo (old sheet, invoice folders) // agreement -> estimate -> payment before an account
app.use('/api/website-leads', requireAuth, websiteLeadRoutes); // admin: every form; an employee: the forms given to them (checked inside)
app.use('/api', ...admin, dashboardRoutes);

app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  let status = err.status || (err.name === 'ValidationError' || err.name === 'CastError' ? 400 : err.code === 11000 ? 409 : 500);
  if (status >= 500) {
    reportError('api', err, { route: `${_req.method} ${_req.originalUrl.split('?')[0]}`, who: _req.user || null, status });
    err.reported = true;
    console.error(err);
  }
  res.status(status).json({ error: status >= 500 && config.isProd ? 'Server error' : err.message, ...(status < 500 && err.extra ? err.extra : {}) });
});

// database fixes (safe to run every start). Each step runs on its own, so one problem never blocks the rest.
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
  } catch (e) {
    console.error(`[db] ${name}:`, e.message);
  }
  console.log(`[startup] ${name}: ${((Date.now() - t0) / 1000).toFixed(1)}s`); // how long each start-up step takes
}
async function dropOldIndex(model, name, wantKey) {
  const idx = await model.collection.indexes();
  const old = idx.find((i) => i.name === name && !i[wantKey]);
  if (old) await model.collection.dropIndex(name);
}

async function migrate() {
  // the follow-up gap set in Settings wins over DEFAULT_FOLLOWUP_INTERVAL_DAYS in .env
  await step('settings', async () => {
    const days = await getSetting('intervalDays', null);
    if (Number.isInteger(days) && days >= 1 && days <= 30) config.intervalDays = days;
    const ps = await getSetting('pendingStartHour', null);
    if (Number.isInteger(ps) && ps >= config.windowStart && ps < config.windowEnd) config.pendingStart = ps;
  });
  // email became optional: the unique index must allow people without an email
  await step('contact indexes', async () => {
    await dropOldIndex(Contact, 'email_1', 'partialFilterExpression');
    await Contact.createIndexes();
  });
  await step('company indexes', () => Company.createIndexes());
  await step('insights companies', ensureDefaultAccounts); // first run: the default Insights companies

  // the same reply saved twice (two servers checked the inbox at once): keep the first one, then make it impossible
  await step('duplicate replies', async () => {
    const dups = await Reply.aggregate([
      { $match: { messageId: { $type: 'string' } } },
      { $group: { _id: '$messageId', ids: { $push: '$_id' }, n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
    ]);
    const extra = dups.flatMap((d) => d.ids.slice(1));
    if (extra.length) {
      await Reply.deleteMany({ _id: { $in: extra } });
      console.log(`[db] removed ${extra.length} duplicate repl${extra.length > 1 ? 'ies' : 'y'}`);
    }
    await dropOldIndex(Reply, 'messageId_1', 'unique');
    await Reply.createIndexes();
  });

  // once: test records left from 22 Oct testing
  await step('test cleanup', async () => {
    if (await getSetting('cleanup_test_2026_10_22', false)) return;
    const live = await Contact.distinct('_id');
    await Reply.deleteMany({ contact: { $nin: live }, snippet: 'Marked as replied manually' });
    await Notification.deleteMany({ name: { $in: ['ZZ Person A', 'ZZ Person B', 'Test Person One', 'Test Person Two', 'Demo Member'] } });
    await setSetting('cleanup_test_2026_10_22', true);
  });

  // (no automatic pipeline sync any more: a reply moves a company only after a person decides in Needs you)
}

mongoose
  .connect(config.mongoUri)
  .then(async () => {
    console.log('[db] MongoDB connected');
    // open for requests at once; the database fixes below run in the background (each is safe to run any time)
    app.listen(config.port, () => console.log(`[server] Geek CRM API on http://localhost:${config.port}`));
    const t0 = Date.now();
    await migrate();
    console.log(`[startup] all steps: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    startWorker(); // sending / inbox start after the fixes, as before
    startMetaTimer(); // Insights: weekly Facebook / Instagram auto-fetch
    startOnboardingTimer(); // access off after the last working day
    startPositionSync(); // team positions: the same on Bounty, both ways
  })
  .catch((e) => {
    console.error('[db] connection failed:', e.message);
    process.exit(1);
  });
