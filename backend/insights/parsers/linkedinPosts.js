// LinkedIn posts from the analytics exports → one row per post (saved on the Posts page with Upload Data)
import { toNumber } from "../utils/numbers.js";
import { inRange, toISODate } from "../utils/dates.js";

const norm = (v) => String(v ?? "").trim().toLowerCase();

/** a short id from a post link (…share-7533991006053015553-Wgrb → 7533991006053015553) */
export const postIdOf = (url) => String(url).match(/(?:activity|share|ugcPost|urn:li:\w+:)[-:]?(\d{15,})/i)?.[1] || String(url).replace(/[?#].*$/, "");

/** "mayankagarwalgeek_airpollution-cleanair-share-753…" → "#airpollution #cleanair" (LinkedIn exports have no caption) */
export function captionOf(url) {
  const slug = String(url).match(/\/posts\/[^_/]+_([^/?#]+)/)?.[1] || "";
  const words = slug.replace(/-(share|ugcpost|activity)-\d+.*$/i, "").split("-").filter((w) => w && !/^\d+$/.test(w));
  return words.length ? words.map((w) => `#${w}`).join(" ") : "";
}

const pct = (v) => (/%/.test(String(v)) ? undefined : toNumber(v)); // "36%" columns are shares, not counts
const numOrUndef = (v) => (v === "" || v === null || v === undefined ? undefined : pct(v));
const secs = (v) => {
  const s = String(v || "");
  const h = +(s.match(/(\d+)\s*h/)?.[1] || 0);
  const m = +(s.match(/(\d+)\s*m/)?.[1] || 0);
  const sec = +(s.match(/(\d+)\s*s/)?.[1] || 0);
  return h * 3600 + m * 60 + sec;
};

/**
 * Every table in a sheet that has a "post url"/"post link" column. A sheet can hold several tables side by side
 * (TOP POSTS: by engagements | by impressions). Each row → { link, day, values }.
 */
export function postTables(rows, range) {
  const out = [];
  const h = rows.slice(0, 15).findIndex((r) => r.some((c) => ["post url", "post link"].includes(norm(c))));
  if (h < 0) return out;
  const head = rows[h].map(norm);
  const starts = head.map((c, i) => (["post url", "post link"].includes(c) ? i : -1)).filter((i) => i >= 0);
  starts.forEach((start, k) => {
    const end = starts[k + 1] ?? head.length;
    const col = (name) => {
      const i = head.slice(start, end).findIndex((c) => c === name);
      return i < 0 ? -1 : start + i;
    };
    const dateCol = [col("post publish date"), col("created date"), col("date")].find((i) => i >= 0) ?? -1;
    for (const r of rows.slice(h + 1)) {
      const link = String(r[start] || "").trim();
      const day = toISODate(r[dateCol]);
      if (!/^https?:\/\//.test(link) || !day || !inRange(day, range)) continue;
      const get = (...names) => {
        for (const n of names) {
          const i = col(n);
          if (i >= 0 && r[i] !== "" && r[i] !== undefined && r[i] !== null) return numOrUndef(r[i]);
        }
        return undefined;
      };
      const type = String(r[col("post type")] ?? r[col("content type")] ?? "").trim();
      const views = get("impressions");
      const likes = get("reactions", "likes");
      const comments = get("comments");
      const shares = get("reposts");
      const watch = col("watch time") >= 0 ? secs(r[col("watch time")]) : 0;
      const values = {
        views,
        reach: get("members reached", "unique impressions"),
        likes,
        comments,
        shares,
        saves: get("saves"),
        clicks: get("visits to links", "clicks"),
        interactions: get("engagements") ?? (likes !== undefined || comments !== undefined || shares !== undefined ? (likes || 0) + (comments || 0) + (shares || 0) : undefined),
        watchTime: watch ? Math.round((watch / 3600) * 10) / 10 : undefined,
        avgViewSeconds: col("avg watch time") >= 0 && r[col("avg watch time")] ? secs(r[col("avg watch time")]) : undefined,
      };
      out.push({ link, day, type: type || "Post", title: String(r[col("post title")] || "").trim(), values: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)) });
    }
  });
  return out;
}

/** rows of several tables → one post each (numbers found in more than one table are joined) */
export function mergePosts(list) {
  const by = new Map();
  for (const p of list) {
    const id = postIdOf(p.link);
    const cur = by.get(id) || { postId: id, link: p.link, day: p.day, type: p.type, caption: p.title || captionOf(p.link), stats: {} };
    if (cur.type === "Post" && p.type && p.type !== "Post") cur.type = p.type;
    if (!cur.caption && p.title) cur.caption = p.title;
    for (const [k, v] of Object.entries(p.values)) if (cur.stats[k] === undefined || v > cur.stats[k]) cur.stats[k] = v;
    by.set(id, cur);
  }
  return [...by.values()];
}
