// Sync client logins with Bounty (Geek OS, bounty.geekcreativeagency.com/brands).
// Nothing in Bounty is changed: the CRM signs in as a Bounty Super Admin and uses Bounty's own functions,
// exactly as the Super Admin does by hand -
//   api.brand_list / api.brand_save  -> find or create the brand
//   brand-login (Edge Function)      -> make the brand's login (Bounty creates the password)
// The client's CRM login then gets the same email + password, so one login works on both.
// .env: BOUNTY_SUPABASE_URL, BOUNTY_SUPABASE_ANON_KEY, BOUNTY_ADMIN_EMAIL, BOUNTY_ADMIN_PASSWORD
import crypto from 'node:crypto';
import { fail } from './utils.js';

const env = (k) => String(process.env[k] || '').trim();
const URL_ = () => env('BOUNTY_SUPABASE_URL').replace(/\/+$/, '');
const ANON = () => env('BOUNTY_SUPABASE_ANON_KEY');
export const bountyReady = () => Boolean(URL_() && ANON() && env('BOUNTY_ADMIN_EMAIL') && env('BOUNTY_ADMIN_PASSWORD'));

async function call(path, { method = 'POST', token, body, profile } = {}) {
  const res = await fetch(`${URL_()}${path}`, {
    method,
    headers: {
      apikey: ANON(),
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}), // new-style publishable keys go only in apikey
      ...(profile ? { 'Content-Profile': profile, 'Accept-Profile': profile } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  }).catch((e) => {
    throw fail(502, `Bounty could not be reached (${e.message})`);
  });
  const out = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, out };
}

/** sign in to Bounty with an email + password; returns the session or null */
export async function bountySignIn(email, password) {
  if (!URL_() || !ANON()) return null;
  const r = await call('/auth/v1/token?grant_type=password', { body: { email, password } });
  return r.ok && r.out?.access_token ? r.out : null;
}

let adminSession = { token: '', until: 0 };
async function adminToken() {
  if (adminSession.token && Date.now() < adminSession.until) return adminSession.token;
  const s = await bountySignIn(env('BOUNTY_ADMIN_EMAIL'), env('BOUNTY_ADMIN_PASSWORD'));
  if (!s) throw fail(502, 'The CRM could not sign in to Bounty. Check BOUNTY_ADMIN_EMAIL and BOUNTY_ADMIN_PASSWORD in .env.');
  adminSession = { token: s.access_token, until: Date.now() + Math.max(60, (s.expires_in || 3600) - 120) * 1000 };
  return adminSession.token;
}

const errText = (r) => r.out?.error || r.out?.message || r.out?.msg || `Bounty error ${r.status}`;

/** the Bounty brand with this name (same name, any case), or a new one */
export async function bountyBrand({ name, website }) {
  const token = await adminToken();
  const list = await call('/rest/v1/rpc/brand_list', { token, body: { p_q: name }, profile: 'api' });
  if (!list.ok) throw fail(502, `Bounty: ${errText(list)}`);
  const same = (Array.isArray(list.out) ? list.out : []).find((b) => String(b.name || '').trim().toLowerCase() === String(name).trim().toLowerCase());
  if (same) return { brandId: same.brand_id, created: false, hasLogin: Boolean(same.has_login) };
  const made = await call('/rest/v1/rpc/brand_save', { token, body: { p: { name, ...(website ? { website } : {}), status: 'active' } }, profile: 'api' });
  if (!made.ok || !made.out?.brand_id) throw fail(502, `Bounty: ${errText(made)}`);
  return { brandId: made.out.brand_id, created: true, hasLogin: false };
}

/** make the brand's login on Bounty. Returns { email, password, memberId, loginUrl } - the password is shown once. */
export async function bountyBrandLogin({ brandId, email, name }) {
  const token = await adminToken();
  const r = await call('/functions/v1/brand-login', { token, body: { action: 'create', brand_id: brandId, email, name } });
  if (!r.ok || !r.out?.password) throw fail(r.status === 400 ? 409 : 502, `Bounty: ${errText(r)}`);
  return { email: r.out.email, password: r.out.password, memberId: r.out.member_id, loginUrl: r.out.login_url || '' };
}

/** a new password for a brand login on Bounty (Bounty creates it) */
export async function bountyResetLogin({ brandId, memberId }) {
  const token = await adminToken();
  const r = await call('/functions/v1/brand-login', { token, body: { action: 'reset', brand_id: brandId, member_id: memberId } });
  if (!r.ok || !r.out?.password) throw fail(502, `Bounty: ${errText(r)}`);
  return { email: r.out.email, password: r.out.password };
}

/** the client changes their password in the CRM: change it on Bounty too (signed in as the client) */
export async function bountyChangePassword(email, current, next) {
  const s = await bountySignIn(email, current);
  if (!s) return false;
  const r = await call('/auth/v1/user', { method: 'PUT', token: s.access_token, body: { password: next } });
  return r.ok;
}

/* ---------- team positions: the same position on Bounty ----------
   Uses the Super Admin's own Team functions on Bounty (as the Team / Super Admins pages do by hand):
     api.staff_list, api.staff_add, api.staff_set_active, admin_add_platform_admin, admin_remove_platform_admin
   Bounty positions: super (Super Admin) | manager | executive | none (no team access). Creators and brands are never touched. */
async function rpc(fn, body, profile) {
  const token = await adminToken();
  const r = await call(`/rest/v1/rpc/${fn}`, { token, body, profile });
  if (!r.ok) throw fail(502, `Bounty: ${errText(r)}`);
  return r.out;
}

/** everyone in Bounty's team: [{ memberId, email, name, position }] */
export async function bountyStaffList() {
  const rows = await rpc('staff_list', {}, 'api');
  return (Array.isArray(rows) ? rows : []).map((r) => ({
    memberId: r.member_id,
    email: String(r.email || '').trim().toLowerCase(),
    name: r.name || '',
    position: r.kind === 'super' ? 'super' : r.active === false ? 'none' : r.kind === 'executive' ? 'executive' : 'manager',
  }));
}

/** a Bounty login for someone new (a long random password nobody knows: they sign in with Google, same Gmail) */
async function bountySignUp(email, name) {
  const password = `${crypto.randomBytes(24).toString('base64url')}Aa1!`;
  const r = await call('/auth/v1/signup', { body: { email, password, data: { full_name: name || '', role: 'manager', org_name: 'Geek Creative Agency team' } } });
  if (!r.ok) throw fail(502, `Bounty: ${errText(r)}`);
}

/** give this email the position on Bounty. list = bountyStaffList() if you already have it. Returns the Bounty position now. */
export async function bountyStaffSet({ email, name, position }, list) {
  email = String(email || '').trim().toLowerCase();
  const cur = (list || (await bountyStaffList())).find((r) => r.email === email);
  const now = cur?.position || 'none';
  if (now === position) return now;
  if (now === 'super' && email === env('BOUNTY_ADMIN_EMAIL').toLowerCase()) return 'super'; // the CRM's own Bounty login stays Super Admin
  if (now === 'super') await rpc('admin_remove_platform_admin', { p_user_id: cur.memberId });
  if (position === 'super') {
    if (cur && now !== 'none') await rpc('staff_set_active', { p_member: cur.memberId, p_active: false }, 'api').catch(() => {});
    const add = () => rpc('admin_add_platform_admin', { p_email: email });
    await add().catch(async (e) => {
      if (!/No user with email/i.test(e.message)) throw e;
      await bountySignUp(email, name);
      await add();
    });
  } else if (position === 'manager' || position === 'executive') {
    const add = () => rpc('staff_add', { p_email: email, p_name: name || null, p_role: position, p_google: null }, 'api');
    await add().catch(async (e) => {
      if (!/No login with this email/i.test(e.message)) throw e;
      await bountySignUp(email, name);
      await add();
    });
  } else if (cur && now !== 'super') {
    await rpc('staff_set_active', { p_member: cur.memberId, p_active: false }, 'api');
  }
  return position;
}

/* ---------- campaigns (read only): which campaign each brand is running ---------- */
// Bounty's own Super Admin list (admin_campaigns), the same one the Campaigns page shows. Read once every 10 minutes.
const RUNNING = ['Live', 'In Production', 'Sourcing', 'Approval'];
let campCache = { at: 0, list: null, error: '' };
export async function bountyCampaigns() {
  if (!bountyReady()) return { list: [], error: 'Bounty is not connected (.env)' };
  if (campCache.list && Date.now() - campCache.at < 10 * 60 * 1000) return campCache;
  try {
    const token = await adminToken();
    // the campaigns table has the brand's id (brand_id); if Bounty does not allow reading it, use the Super Admin list
    let rows = null;
    const t = await call('/rest/v1/campaigns?select=id,name,brand,org_name,brand_id,status,campaign_type,start_date,end_date,created_at&order=created_at.desc&limit=2000', { method: 'GET', token });
    if (t.ok && Array.isArray(t.out) && t.out.length) rows = t.out;
    else {
      const r = await call('/rest/v1/rpc/admin_campaigns', { token, body: { p_status: null } });
      if (!r.ok || !Array.isArray(r.out)) throw new Error(errText(r));
      rows = r.out;
    }
    // brand id -> brand name (Bounty's brand list), so a campaign whose brand text differs still finds its brand
    const brands = new Map();
    const bl = await call('/rest/v1/rpc/brand_list', { token, body: { p_q: null }, profile: 'api' }).catch(() => null);
    if (bl?.ok && Array.isArray(bl.out)) for (const x of bl.out) if (x.brand_id) brands.set(String(x.brand_id), String(x.name || '').trim());
    const list = rows.map((c) => ({
      id: c.id,
      name: String(c.name || '').trim(),
      brand: String(c.brand || c.org_name || '').trim(),
      brandId: c.brand_id ? String(c.brand_id) : '',
      brandName: c.brand_id ? brands.get(String(c.brand_id)) || '' : '',
      status: c.status || '',
      type: c.campaign_type || '',
      start: c.start_date || null,
      end: c.end_date || null,
      createdAt: c.created_at || null,
    }));
    campCache = { at: Date.now(), list, error: '' };
  } catch (e) {
    // keep showing the last list we had; try again in a minute
    campCache = { at: Date.now() - 9 * 60 * 1000, list: campCache.list || [], error: e.message };
  }
  return campCache;
}

/** the brand's campaigns for each company, running ones first: { companyId: [{ name, status, … }] }
 *  A company finds its campaigns by its client login's Bounty brand (exact), or by the brand's name. */
export async function campaignsByCompany(companies, keyOf, brandIdOf = {}) {
  // never make the page wait long for Bounty: after 4 seconds show the page without it (the list fills the cache for next time)
  const got = await Promise.race([bountyCampaigns(), new Promise((r) => setTimeout(() => r(null), 4000))]);
  const list = got?.list;
  if (!list?.length) return {};
  const byKey = new Map();
  const byBrand = new Map();
  const add = (map, k, c) => {
    if (!k) return;
    if (!map.has(k)) map.set(k, new Set());
    map.get(k).add(c);
  };
  for (const c of list) {
    add(byKey, keyOf(c.brand), c);
    add(byKey, keyOf(c.brandName), c);
    add(byBrand, c.brandId, c);
  }
  const rank = (c) => (RUNNING.includes(c.status) ? RUNNING.indexOf(c.status) : 9);
  const out = {};
  for (const co of companies) {
    const found = new Set([...(byBrand.get(brandIdOf[String(co._id)] || '') || []), ...(byKey.get(co.key || keyOf(co.name)) || [])]);
    if (!found.size) continue;
    const seen = new Set();
    out[String(co._id)] = [...found]
      .sort((a, b) => rank(a) - rank(b) || String(b.createdAt).localeCompare(String(a.createdAt)))
      .filter((c) => {
        const k = `${c.name.toLowerCase()}|${c.status}`; // the same campaign twice (copies) shows once
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .map((c) => ({ name: c.name, status: c.status, running: RUNNING.includes(c.status), type: c.type, end: c.end }));
  }
  return out;
}
