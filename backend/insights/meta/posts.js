// Post-wise numbers from the connected accounts (Instagram, Facebook Page, YouTube): every post / reel / video
// published since a day, with its lifetime numbers. Saved in the Post collection with one snapshot a day, so the
// page can show both "how did each post do" and "how much did it grow in the last 7 days".
// Meta / Google limits: each account is read at most every 6 hours on its own (Refresh can force it).
import { config } from "../../config.js";
import { Connection } from "../models/Connection.js";
import { Post } from "../models/Post.js";
import { FB_GRAPH, IG_GRAPH, MetaError, graphGet } from "./graph.js";
import { freshToken } from "./auth.js";

const DAY = 86400 * 1000;
const istDay = (d = new Date()) => new Date(new Date(d).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** Meta errors for one post (a metric that post type doesn't have) never stop the rest */
async function soft(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof MetaError && (e.reconnect || e.retry)) throw e;
    return undefined;
  }
}

/** insights of one post: all metrics in one call; when Meta refuses one of them, smaller sets, then one by one */
async function postInsights(url, token, sets) {
  for (const set of sets) {
    const r = await soft(() => graphGet(url, { metric: set.join(","), access_token: token }));
    if (r?.data) {
      const out = {};
      for (const m of r.data) if (!(m.name in out)) out[m.name] = m.values?.[0]?.value ?? m.total_value?.value; // the first entry is the lifetime one
      return out;
    }
  }
  const out = {};
  for (const m of [...new Set(sets.flat())]) {
    const r = await soft(() => graphGet(url, { metric: m, access_token: token }));
    const v = r?.data?.[0];
    if (v) out[m] = v.values?.[0]?.value ?? v.total_value?.value;
  }
  return out;
}

async function pages(url, query, since, field, max = 300) {
  const out = [];
  let next = url;
  let q = query;
  for (let i = 0; i < 12 && next && out.length < max; i++) {
    const r = await graphGet(next, q);
    for (const p of r.data || []) if (Date.parse(p[field]) >= since) out.push(p);
    const last = (r.data || []).at(-1);
    if (!last || Date.parse(last[field]) < since) break;
    next = r.paging?.next;
    q = {};
  }
  return out;
}

// ---------- Instagram ----------
const IG_TYPE = { REELS: "Reel", FEED: "Post", STORY: "Story", CAROUSEL_ALBUM: "Carousel", IMAGE: "Post", VIDEO: "Video" };
async function instagramPosts(conn, token, since) {
  const list = await pages(
    `${IG_GRAPH()}/${conn.externalId}/media`,
    { fields: "id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count", limit: 50, access_token: token },
    since,
    "timestamp"
  );
  const out = [];
  for (const p of list) {
    const m = await postInsights(`${IG_GRAPH()}/${p.id}/insights`, token, [
      ["views", "reach", "likes", "comments", "shares", "saved", "total_interactions"],
      ["views", "reach", "total_interactions"],
      ["reach"],
    ]);
    const type = p.media_product_type === "REELS" ? "Reel" : p.media_type === "CAROUSEL_ALBUM" ? "Carousel" : IG_TYPE[p.media_product_type] || IG_TYPE[p.media_type] || "Post";
    out.push({
      postId: p.id,
      type,
      caption: (p.caption || "").slice(0, 500),
      link: p.permalink || "",
      thumbnail: p.thumbnail_url || (p.media_type === "VIDEO" ? "" : p.media_url) || "",
      publishedAt: new Date(p.timestamp),
      stats: clean({
        views: num(m.views),
        reach: num(m.reach),
        likes: num(m.likes) ?? num(p.like_count),
        comments: num(m.comments) ?? num(p.comments_count),
        shares: num(m.shares),
        saves: num(m.saved),
        interactions: num(m.total_interactions) ?? (num(p.like_count) || 0) + (num(p.comments_count) || 0),
      }),
    });
  }
  return out;
}

// ---------- Facebook Page ----------
async function facebookPosts(conn, token, since) {
  // the Page's own posts. Likes / comments come from the post's insights (reading comments themselves needs a permission we don't ask for)
  const query = { fields: "id,message,created_time,permalink_url,full_picture,status_type,shares", since: Math.floor(since / 1000), limit: 50, access_token: token };
  let list;
  try {
    list = await pages(`${FB_GRAPH()}/${conn.externalId}/published_posts`, query, since, "created_time");
  } catch (e) {
    if (!(e instanceof MetaError) || e.retry) throw e;
    list = await pages(`${FB_GRAPH()}/${conn.externalId}/posts`, query, since, "created_time");
  }
  const out = [];
  for (const p of list) {
    const m = await postInsights(`${FB_GRAPH()}/${p.id}/insights`, token, [
      ["post_media_view", "post_total_media_view_unique", "post_clicks", "post_reactions_by_type_total", "post_activity_by_action_type"],
      ["post_media_view", "post_clicks", "post_reactions_by_type_total", "post_activity_by_action_type"],
      ["post_impressions", "post_impressions_unique", "post_clicks"],
    ]);
    const reactions = m.post_reactions_by_type_total && typeof m.post_reactions_by_type_total === "object" ? Object.values(m.post_reactions_by_type_total).reduce((a, b) => a + (Number(b) || 0), 0) : undefined;
    const acts = (m.post_activity_by_action_type && typeof m.post_activity_by_action_type === "object" && m.post_activity_by_action_type) || {};
    const likes = reactions ?? num(acts.like);
    const comments = num(acts.comment);
    const shares = num(acts.share) ?? num(p.shares?.count) ?? 0;
    out.push({
      postId: p.id,
      type: /video/.test(p.status_type || "") ? "Video" : /photo/.test(p.status_type || "") ? "Photo" : "Post",
      caption: (p.message || "").slice(0, 500),
      link: p.permalink_url || "",
      thumbnail: p.full_picture || "",
      publishedAt: new Date(p.created_time),
      stats: clean({
        views: num(m.post_media_view) ?? num(m.post_impressions),
        reach: num(m.post_total_media_view_unique) ?? num(m.post_impressions_unique),
        clicks: num(m.post_clicks),
        likes,
        comments,
        shares,
        interactions: (likes || 0) + (comments || 0) + shares,
      }),
    });
  }
  return out;
}

// ---------- YouTube ----------
const DATA_API = "https://www.googleapis.com/youtube/v3";
const ANALYTICS_API = "https://youtubeanalytics.googleapis.com/v2/reports";
async function yt(url, params, token) {
  const u = new URL(url);
  Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v));
  if (!token) u.searchParams.set("key", config.youtube.apiKey);
  let res;
  try {
    res = await fetch(u, { headers: token ? { Authorization: `Bearer ${token}` } : undefined, signal: AbortSignal.timeout(20000) });
  } catch {
    throw new MetaError("Couldn't reach YouTube (network) — will try again", { retry: true });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const msg = data.error?.message || `YouTube answered ${res.status}`;
    if (res.status === 401) throw new MetaError("YouTube login expired or was removed — click Reconnect", { reconnect: true });
    if (res.status === 403 && /quota/i.test(msg)) throw new MetaError(`YouTube's daily limit is used up — try again later (${msg})`, { retry: true });
    throw new MetaError(msg);
  }
  return data;
}
const seconds = (iso) => {
  const m = String(iso || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
};
async function youtubePosts(conn, token, since) {
  if (!config.youtube.apiKey) throw new MetaError("Add YOUTUBE_API_KEY to the backend .env to see YouTube videos");
  const today = istDay();
  // the channel's videos with views (lifetime), most viewed first; their details tell which were published in the period
  const rep = await yt(ANALYTICS_API, { ids: "channel==MINE", startDate: "2005-01-01", endDate: today, metrics: "views,estimatedMinutesWatched,averageViewDuration,likes,comments,shares", dimensions: "video", sort: "-views", maxResults: 200 }, token);
  const names = (rep.columnHeaders || []).map((h) => h.name);
  const rows = rep.rows || [];
  const out = [];
  for (let i = 0; i < rows.length; i += 50) {
    const chunk = rows.slice(i, i + 50);
    const det = await yt(`${DATA_API}/videos`, { part: "snippet,contentDetails", id: chunk.map((r) => r[0]).join(","), maxResults: 50 });
    const byId = Object.fromEntries((det.items || []).map((v) => [v.id, v]));
    for (const r of chunk) {
      const v = byId[r[0]];
      if (!v || Date.parse(v.snippet?.publishedAt) < since) continue;
      const get = (k) => num(Number(r[names.indexOf(k)]));
      const likes = get("likes") || 0;
      const comments = get("comments") || 0;
      const shares = get("shares") || 0;
      out.push({
        postId: r[0],
        type: seconds(v.contentDetails?.duration) <= 180 ? "Short" : "Video",
        caption: (v.snippet?.title || "").slice(0, 500),
        link: `https://www.youtube.com/watch?v=${r[0]}`,
        thumbnail: v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url || "",
        publishedAt: new Date(v.snippet.publishedAt),
        stats: clean({
          views: get("views"),
          likes,
          comments,
          shares,
          interactions: likes + comments + shares,
          watchTime: Math.round(((get("estimatedMinutesWatched") || 0) / 60) * 10) / 10,
          avgViewSeconds: get("averageViewDuration"),
        }),
      });
    }
  }
  return out;
}

const FETCH = { Instagram: instagramPosts, Facebook: facebookPosts, YouTube: youtubePosts };
const FRESH_FOR = 6 * 3600 * 1000;

/** read one account's posts published in the last `days` and save them (with today's snapshot) */
export async function refreshPosts(conn, { days = 90, force = false } = {}) {
  if (!force && conn.postsAt && Date.now() - new Date(conn.postsAt).getTime() < FRESH_FOR && (conn.postsDays || 0) >= days) return { skipped: true };
  const since = Date.now() - Math.min(Math.max(days, 7), 365) * DAY;
  const token = await freshToken(conn);
  const list = await FETCH[conn.platform](conn, token, since);
  const day = istDay();
  for (const p of list) {
    const doc = (await Post.findOne({ account: conn.account, platform: conn.platform, postId: p.postId })) || new Post({ account: conn.account, platform: conn.platform, postId: p.postId });
    Object.assign(doc, p, { fetchedAt: new Date() });
    const snap = { day, views: p.stats.views || 0, interactions: p.stats.interactions || 0 };
    const h = (doc.history || []).filter((x) => x.day !== day);
    doc.history = [...h, snap].slice(-120);
    await doc.save();
  }
  conn.postsAt = new Date();
  conn.postsDays = Math.max(days, force ? days : conn.postsDays || 0);
  conn.postsError = "";
  await conn.save();
  return { count: list.length };
}

/** every connected account (the timer: once every 6 hours each, which also gives the daily snapshots) */
export async function refreshAllPosts() {
  for (const conn of await Connection.find({ status: "ok" })) {
    try {
      await refreshPosts(conn);
    } catch (e) {
      conn.postsError = e.message;
      await conn.save().catch(() => {});
      console.error(`[insights] Posts fetch failed for ${conn.account} · ${conn.platform}: ${e.message}`);
    }
  }
}

/** growth in the last 7 days: now − the snapshot from 7 days ago (or the oldest one we have) */
export function growth(post) {
  const h = post.history || [];
  if (h.length < 2) return null;
  const now = h.at(-1);
  const target = istDay(Date.now() - 7 * DAY);
  const old = [...h].reverse().find((x) => x.day <= target) || h[0];
  if (old.day === now.day) return null;
  const days = Math.round((Date.parse(now.day) - Date.parse(old.day)) / DAY);
  return { since: old.day, days, views: (now.views || 0) - (old.views || 0), interactions: (now.interactions || 0) - (old.interactions || 0) };
}
