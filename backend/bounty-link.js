// Geek Link: ONE key connects Geek CRM with Bounty for every function (no Bounty admin password needed).
//   link('<action>', { ...args })  →  Bounty's public.geek_link(key, action, args)
// Bounty checks the key, checks the CRM may use that action, runs it and logs the call.
// Add a new function: create link.<action> in Bounty (see its migration "geek_link"), then call link('<action>', args) here.
// .env: BOUNTY_SUPABASE_URL, BOUNTY_SUPABASE_ANON_KEY, BOUNTY_LINK_KEY
const env = (k) => String(process.env[k] || '').trim();
const URL_ = () => env('BOUNTY_SUPABASE_URL').replace(/\/+$/, '');
const KEY = () => env('BOUNTY_LINK_KEY') || env('OPS_FEED_KEY');
export const linkReady = () => Boolean(URL_() && env('BOUNTY_SUPABASE_ANON_KEY') && KEY());

export async function link(action, args = {}, { timeout = 15000 } = {}) {
  if (!linkReady()) throw Object.assign(new Error('Geek Link is not set up (BOUNTY_LINK_KEY in the backend .env)'), { status: 400 });
  let res;
  try {
    res = await fetch(`${URL_()}/rest/v1/rpc/geek_link`, {
      method: 'POST',
      headers: { apikey: env('BOUNTY_SUPABASE_ANON_KEY'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_key: KEY(), p_action: action, p_args: args || {} }),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    throw Object.assign(new Error(`Bounty could not be reached (${e.message})`), { status: 502 });
  }
  const out = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(out?.message || `Bounty error ${res.status}`), { status: 502 });
  return out;
}
