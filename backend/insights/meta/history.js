// "Fetch all past data": every connected account, week by week back from the last finished week, as far as the
// API gives (Meta ~2 years, YouTube capped at 2 years too). Runs in the background, one account at a time.
// Weeks already saved from the API are skipped; weeks saved from uploaded files only get their empty numbers filled.
// It never marks a connection as failed: an old week Meta has no numbers for just ends that account's run.
import { Connection } from "../models/Connection.js";
import { Entry } from "../models/Entry.js";
import { SyncLog } from "../models/SyncLog.js";
import { addDays } from "../utils/dates.js";
import { freshToken } from "./auth.js";
import { facebookWeek, instagramWeek } from "./fetch.js";
import { youtubeWeek } from "./youtube.js";
import { readyWeek, saveWeek, SOURCE, YT_SOURCE } from "./sync.js";

export const MAX_WEEKS = 104; // ~2 years
const EMPTY_STOP = 4; // this many weeks in a row with no numbers = the start of the data
const BUSY_WAIT = 15 * 60 * 1000; // rate limit / outage: wait, then try the same week again
const BUSY_TRIES = 4;
const PAUSE = 1500; // between weeks, to stay well under the API limits
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FETCH = { Instagram: instagramWeek, Facebook: facebookWeek, YouTube: youtubeWeek };

let queue = Promise.resolve();
const queued = new Set();

async function setState(conn, patch) {
  conn.history = { ...(conn.history?.toObject?.() || conn.history || {}), ...patch };
  conn.markModified("history");
  await conn.save();
}

async function runOne(id) {
  const conn = await Connection.findById(id);
  if (!conn) return;
  const source = conn.platform === "YouTube" ? YT_SOURCE : SOURCE;
  const last = readyWeek();
  let saved = 0, skipped = 0, empty = 0, oldest = "";
  await setState(conn, { running: true, startedAt: new Date(), finishedAt: null, done: 0, saved: 0, skipped: 0, oldest: "", error: "", note: "" });
  try {
    for (let i = 0; i < MAX_WEEKS; i++) {
      const start = addDays(last.start, -7 * i);
      const week = { start, end: addDays(start, 6) };
      const have = await Entry.findOne({ account: conn.account, platform: conn.platform, week: start }).select("sourceFiles").lean();
      if (have && (have.sourceFiles || []).includes(source)) {
        skipped++;
        oldest = start;
        empty = 0;
      } else {
        let tries = 0;
        for (;;) {
          try {
            const { values } = await FETCH[conn.platform](conn.externalId, await freshToken(conn), week);
            // only followers / all zero = nothing happened that week (often before the account existed): not saved
            if (!Object.entries(values).some(([k, v]) => v && k !== "followers")) {
              empty++;
              break;
            }
            const how = await saveWeek(conn, week, values);
            await SyncLog.create({ account: conn.account, platform: conn.platform, week: week.start, end: week.end, ok: true, trigger: "history", message: how });
            saved++;
            oldest = start;
            empty = 0;
            break;
          } catch (e) {
            if (e.reconnect) throw e;
            if (e.retry && ++tries <= BUSY_TRIES) {
              await setState(conn, { note: `${conn.platform} is busy — waiting 15 minutes, then going on (${weekText(start)})` });
              await sleep(BUSY_WAIT);
              continue;
            }
            if (e.retry) throw e;
            empty++; // no numbers for this week (older than the API keeps, or the account didn't exist yet)
            break;
          }
        }
        await sleep(PAUSE);
      }
      await setState(conn, { done: i + 1, saved, skipped, oldest, note: "" });
      if (empty >= EMPTY_STOP) break;
    }
    const note = `${saved} week${saved === 1 ? "" : "s"} saved${skipped ? `, ${skipped} already there` : ""}${oldest ? ` · back to ${weekText(oldest)}` : ""}`;
    await setState(conn, { running: false, finishedAt: new Date(), note });
    await SyncLog.create({ account: conn.account, platform: conn.platform, ok: true, trigger: "history", message: `Past data: ${note}` });
  } catch (e) {
    await setState(conn, { running: false, finishedAt: new Date(), error: e.message, note: `Stopped after ${saved} saved week${saved === 1 ? "" : "s"} — press again to go on` });
    await SyncLog.create({ account: conn.account, platform: conn.platform, ok: false, trigger: "history", message: `Past data stopped: ${e.message}` });
  }
}
const weekText = (start) => new Date(start + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** start (or queue) the past-data run for the matching connections; returns how many were queued */
export async function startHistory({ account, platform } = {}) {
  const filter = {};
  if (account) filter.account = account;
  if (platform) filter.platform = platform;
  const conns = await Connection.find(filter).sort({ account: 1, platform: 1 });
  let n = 0;
  for (const c of conns) {
    const id = String(c._id);
    if (queued.has(id)) continue;
    queued.add(id);
    n++;
    await setState(c, { running: true, queuedAt: new Date(), note: "Waiting for its turn…", error: "" });
    queue = queue.then(() => runOne(id)).catch((e) => console.error("[insights] past data:", e.message)).finally(() => queued.delete(id));
  }
  return n;
}

/**
 * After a restart: a run that has not moved for 30 minutes is not running any more, so it says so.
 * (Only stale ones: the live server and a local copy share the database, and one restarting must not mark the
 * other's run as stopped. A running one updates every few seconds; a "busy, waiting 15 minutes" one too.)
 */
export async function clearStaleHistory() {
  await Connection.updateMany({ "history.running": true, updatedAt: { $lt: new Date(Date.now() - 30 * 60 * 1000) } }, { $set: { "history.running": false, "history.note": "Stopped (the server restarted) — press again to go on" } });
}
