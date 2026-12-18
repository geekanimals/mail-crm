// One position per email in the CRM and on Bounty (Geek OS), both ways.
//   CRM Super Admin / Software Developer / HR  <->  Bounty Super Admin
//   CRM Manager                               <->  Bounty Manager
//   CRM Executive                             <->  Bounty Executive
//   CRM Employee / HR Intern, or login off    <->  no Bounty team access
// A change in the CRM goes to Bounty at once; Bounty is checked every few minutes and its changes come here.
// First sync: the CRM wins where its position was chosen by hand; elsewhere the CRM takes Bounty's.
// After that the latest change wins (each side's change is noticed against the last agreed position).
// Bounty team people with no CRM login are only listed (the admin decides whether to add them).
import { POSITIONS, User, getSetting, setSetting } from './models.js';
import { bountyReady, bountyStaffList, bountyStaffSet } from './bounty.js';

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

async function runSync() {
  const list = await bountyStaffList();
  const onBounty = new Map(list.map((r) => [r.email, r]));
  const users = await User.find({ role: 'team' });
  const out = { at: new Date(), pushed: [], pulled: [], errors: [] };
  for (const u of users) {
    const b = onBounty.get(u.email)?.position || 'none';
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
      if (u.isModified()) await u.save();
    } catch (e) {
      out.errors.push({ email: u.email, error: e.message });
    }
  }
  const inCrm = new Set(users.map((u) => u.email));
  out.bountyOnly = list.filter((r) => r.position !== 'none' && !inCrm.has(r.email)).map(({ email, name, position }) => ({ email, name, position }));
  await setSetting('positionSync', { ...out, pushed: out.pushed.length, pulled: out.pulled.length });
  if (out.pushed.length || out.pulled.length || out.errors.length) console.log(`[positions] Bounty sync: ${out.pushed.length} sent, ${out.pulled.length} taken, ${out.errors.length} errors`);
  return out;
}

/** a position / login change in the CRM: send it to Bounty now (if it fails, the next check sends it) */
export async function sendPosition(u, { oldEmail } = {}) {
  if (!bountyReady()) return;
  try {
    const list = await bountyStaffList();
    if (oldEmail && oldEmail !== u.email) await bountyStaffSet({ email: oldEmail, position: 'none' }, list);
    const now = await bountyStaffSet({ email: u.email, name: u.name, position: toBounty(u) }, list);
    await User.updateOne({ _id: u._id }, { $set: { bountyPosition: now } });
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
