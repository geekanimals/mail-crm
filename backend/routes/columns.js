// Which columns each login wants to see in each table (the tick chips above every table).
// Saved per login, so the same choice shows on every device; one person's choice never changes another's.
// Stored as { tableKey: { columnKey: true | false } }: only the columns the person ticked or unticked;
// every other column keeps the table's own default.
import { Router } from 'express';
import { getSetting, setSetting } from '../models.js';
import { ah, fail } from '../utils.js';

const router = Router();
const KEY_RE = /^[a-z0-9_.-]{1,60}$/i;
const settingKey = (req) => `columns:${req.role}:${req.account?._id || req.user}`;

// every table's saved choice for this login
router.get(
  '/',
  ah(async (req, res) => res.json({ tables: (await getSetting(settingKey(req), {})) || {} }))
);

// save one table's choice: { cols: { columnKey: true | false } } (an empty object = back to the defaults)
router.put(
  '/:table',
  ah(async (req, res) => {
    const table = String(req.params.table);
    if (!KEY_RE.test(table)) throw fail(400, 'Unknown table');
    const raw = req.body?.cols;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail(400, 'cols must be an object');
    const cols = {};
    for (const [k, v] of Object.entries(raw).slice(0, 80)) if (KEY_RE.test(k)) cols[k] = Boolean(v);
    const all = { ...((await getSetting(settingKey(req), {})) || {}) };
    if (Object.keys(cols).length) all[table] = cols;
    else delete all[table];
    if (Object.keys(all).length > 60) throw fail(400, 'Too many tables');
    await setSetting(settingKey(req), all);
    res.json({ ok: true, cols: all[table] || {} });
  })
);

export default router;
