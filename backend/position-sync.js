// One position per email in the CRM and on Bounty (Geek OS), both ways.
//   CRM Super Admin / Software Developer / HR  <->  Bounty Super Admin
//   CRM Manager                               <->  Bounty Manager
//   CRM Executive                             <->  Bounty Executive
//   CRM Employee / HR Intern, or login off    <->  no Bounty team access
// A change in the CRM goes to Bounty at once; Bounty is checked every few minutes and its changes come here.
// First sync: the CRM wins where its position was chosen by hand; elsewhere the CRM takes Bounty's.
// After that the latest change wins (each side's change is noticed against the last agreed position).
// Bounty team people with no CRM login are only listed (the admin decides whether to add them).
// One person may have several emails (main + other emails): every one of them gets the same position on Bounty,
// and Bounty is told they are one person (their campaigns, tasks and complaints are shared — Geek Link team_people).
import { POSITIONS, User, emailsOf, getSetting, setSetting } from './models.js';
import { bountyReady, bountyStaffList, bountyStaffSet } from './bounty.js';
import { link, linkReady } from './bounty-link.js';

const FULL = ['super_admin', 'software_developer', 'hr'];
const EVERY_MIN = 5;
const label = (k) => POSITIONS.find(([x]) => x === k)?.[1] || k;
const today = () => new Date().toISOString().slice(0, 10);

/** what this CRM login should be on Bounty */
export const toBounty = (u) => (u.role !== 'team' || !u.active ? 'none' : FULL.includes(u.position) ? 'super' : ['manager', 'executive'].includes(u.position) ? u.position : 'none');
/** the CRM position for a Bounty position (a full-access person keeps their own full position) */
const fromBounty = (b, cur) => (b === 'super' ? (FULL.includes(cur) ? cur : 'super_admin') : b === 'manager' || b === 'executive' ? b : ['manager', 'executive', ...FULL].includes(cur) ? 'employee' : cur || 'employee');

let running = null;

/** check every team login against Bounty once */
export function syncPositions() {
  if (!bountyReady()) return Promise.resolve(null);
  if (!running) running = runSync().finally(() => (running = null));
  return running;
}

// changes made on Bounty's Team page (other login emails, Switch off / on): take them first, then say they are taken
async function takeBountyChanges(out) {
  if (!linkReady()) return;
  const changes = await link('team_people_pending', {}).catch((e) => { out.errors.push({ email: '(Bounty changes)', error: e.message }); return []; });
  if (!Array.isArray(changes) || !changes.length) return;
  const ids = [];
  let until = null;
  for (const c of changes) {
    const emails = [...new Set((c.emails || []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))];
    const u = emails.length ? await User.findOne({ role: 'team', $or: [{ email: { $in: emails } }, { altEmails: { $in: emails } }] }) : null;
    if (u) {
      // other emails: every email from Bounty except the CRM login itself and any email that is someone else's login here
      const alt = [];
      for (const e of emails) {
        if (e === u.email || alt.includes(e)) continue;
        if (await User.exists({ _id: { $ne: u._id }, $or: [{ email: e }, { altEmails: e }] })) continue;
        alt.push(e);
      }
      if (alt.join(',') !== (u.altEmails || []).join(',')) {
        u.history.push({ date: today(), text: alt.length ? `Other login emails: ${alt.join(', ')} (changed on Bounty)` : 'Other login emails removed (changed on Bounty)' });
        u.altEmails = alt;
      }
      if (c.active === false && u.active) {
        u.active = false; // switched off on Bounty: no login here either
        u.history.push({ date: today(), text: 'Deactivated — switched off on Bounty (login turned off everywhere)' });
      } else if (c.active === true && !u.active) {
        u.active = true;
        u.history.push({ date: today(), text: 'Activated again — switched on on Bounty' });
      }
      if (u.isModified()) { await u.save(); out.pulled.push({ email: u.email, change: 'bounty team page' }); }
    }
    ids.push(c.member_id);
    if (!until || c.at > until) until = c.at;
  }
  await link('team_people_ack', { ids, until }).catch((e) => out.errors.push({ email: '(Bounty changes)', error: e.message }));
}

async function runSync() {
  const pre = { pulled: [], errors: [] };
  await takeBountyChanges(pre);
  const list = await bountyStaffList();
  const onBounty = new Map(list.map((r) => [r.email, r]));
  const users = await User.find({ role: 'team' });
  const out = { at: new Date(), pushed: [], pulled: [...pre.pulled], errors: [...pre.errors] };
  for (const u of users) {
    const mails = emailsOf(u);
    // Bounty's position for this person: their main email's account, else the first other email that is on Bounty
    const b = onBounty.get(u.email)?.position || mails.map((e) => onBounty.get(e)?.position).find((x) => x && x !== 'none') || 'none';
    const want = toBounty(u);
    let action = null;
    if (!u.active) action = b !== 'none' ? 'push' : null; // login turned off: no Bounty access either
    else if (u.bountyPosition == null) action = u.positionSetAt ? (want !== b ? 'push' : null) : b !== 'none' ? 'pull' : null; // first sync
    else if (b !== u.bountyPosition) action = 'pull'; // changed on Bounty
    else if (want !== b) action = 'push'; // changed in the CRM (an earlier send failed)
    try {
      if (action === 'push') {
        u.bountyPosition = await bountyStaffSet({ email: u.email, name: u.name, position: want }, list);
        out.pushed.push({ email: u.email, position: u.bountyPosition });
      } else if (action === 'pull') {
        const next = fromBounty(b, u.position);
        if (next !== u.position) {
          u.history.push({ date: today(), text: `Position changed from ${label(u.position || 'employee')} to ${label(next)} (changed on Bounty)` });
          u.position = next;
        }
        u.bountyPosition = b;
        out.pulled.push({ email: u.email, position: next });
      } else if (u.bountyPosition !== b) u.bountyPosition = b;
      // the other emails: same position as the person (only accounts that already exist on Bounty — none is made for them)
      const pos = toBounty(u);
      for (const e of mails.slice(1)) {
        const cur = onBounty.get(e)?.position || 'none';
        if (cur !== pos && onBounty.has(e)) { await bountyStaffSet({ email: e, name: u.name, position: pos }, list); out.pushed.push({ email: e, position: pos }); }
      }
      if (u.isModified()) await u.save();
    } catch (e) {
      out.errors.push({ email: u.email, error: e.message });
    }
  }
  const inCrm = new Set(users.flatMap((u) => emailsOf(u)));
  await tellBountyPeople(users);
  out.bountyOnly = list.filter((r) => r.position !== 'none' && !inCrm.has(r.email)).map(({ email, name, position }) => ({ email, name, position }));
  await setSetting('positionSync', { ...out, pushed: out.pushed.length, pulled: out.pulled.length });
  if (out.pushed.length || out.pulled.length || out.errors.length) console.log(`[positions] Bounty sync: ${out.pushed.length} sent, ${out.pulled.length} taken, ${out.errors.length} errors`);
  return out;
}

/** Bounty: which accounts are the same person (people with more than one email) */
async function tellBountyPeople(users) {
  if (!linkReady()) return;
  const people = users.filter((u) => u.active && emailsOf(u).length > 1).map((u) => ({ emails: emailsOf(u), name: u.name }));
  try { await link('team_people', { people }); } catch (e) { console.error('[positions] could not send people to Bounty:', e.message); }
}

/** a position / login change in the CRM: send it to Bounty now (if it fails, the next check sends it) */
export async function sendPosition(u, { oldEmail, oldEmails } = {}) {
  if (!bountyReady()) return;
  try {
    const list = await bountyStaffList();
    const mails = emailsOf(u);
    for (const e of [oldEmail, ...(oldEmails || [])].filter(Boolean)) if (!mails.includes(e)) await bountyStaffSet({ email: e, position: 'none' }, list); // an email that is not theirs any more
    const now = await bountyStaffSet({ email: u.email, name: u.name, position: toBounty(u) }, list);
    for (const e of mails.slice(1)) if (list.some((r) => r.email === e)) await bountyStaffSet({ email: e, name: u.name, position: toBounty(u) }, list); // only accounts that exist on Bounty
    await User.updateOne({ _id: u._id }, { $set: { bountyPosition: now } });
    await tellBountyPeople(await User.find({ role: 'team' }));
  } catch (e) {
    console.error(`[positions] could not send ${u.email} to Bounty:`, e.message);
  }
}

export const positionSyncStatus = async () => ({ on: bountyReady(), every: EVERY_MIN, last: await getSetting('positionSync', null) });

export function startPositionSync() {
  if (!bountyReady()) return;
  const run = () => syncPositions().catch((e) => console.error('[positions] Bounty sync failed:', e.message));
  setTimeout(run, 30 * 1000);
  setInterval(run, EVERY_MIN * 60 * 1000);
}
