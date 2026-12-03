"use client";

// Posts: every post / reel / video of the connected accounts (Instagram, Facebook, YouTube) with its own numbers —
// which ones did best, which did worst, and which grew the most in the last 7 days.
import { useCallback, useEffect, useMemo, useState } from "react";
import PageHeader from "@/components/insights/PageHeader";
import FilterBar from "@/components/insights/FilterBar";
import Card from "@/components/insights/Card";
import Select from "@/components/insights/Select";
import Tabs from "@/components/insights/Tabs";
import { api } from "@/lib/insights/api";
import { PLATFORM_COLORS, theme } from "@/lib/insights/constants";
import { fmt, fmtDate } from "@/lib/insights/format";

const POST_PLATFORMS = ["Instagram", "Facebook", "YouTube"];
const today = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const back = (days) => new Date(Date.now() + 5.5 * 3600 * 1000 - days * 86400000).toISOString().slice(0, 10);
const lastDay = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);
const ago = (d) => {
  if (!d) return "not read yet";
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const engagement = (p) => (p.stats?.views ? ((p.stats.interactions || 0) / p.stats.views) * 100 : p.stats?.reach ? ((p.stats.interactions || 0) / p.stats.reach) * 100 : 0);
const SORTS = [
  { value: "views", label: "Most views" },
  { value: "interactions", label: "Most interactions" },
  { value: "engagement", label: "Best engagement %" },
  { value: "growth", label: "Grew most (7 days)" },
  { value: "newest", label: "Newest first" },
  { value: "weakest", label: "Weakest first" },
];
const median = (a) => {
  const v = [...a].sort((x, y) => x - y);
  return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : 0;
};

export default function PostsPage() {
  const [filters, setFilters] = useState({ account: "All", platform: "All" });
  const [period, setPeriod] = useState("30");
  const [sort, setSort] = useState("views");
  const [type, setType] = useState("All");
  const [d, setD] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const months = useMemo(() => Array.from({ length: 12 }, (_, i) => back(0).slice(0, 7).replace(/^(\d{4})-(\d{2})$/, (_m, y, mo) => new Date(Date.UTC(+y, +mo - 1 - i, 1)).toISOString().slice(0, 7))), []);
  const range = /^\d{4}-\d{2}$/.test(period) ? { from: `${period}-01`, to: lastDay(period) } : { from: back(Number(period) - 1), to: today() };
  const platform = POST_PLATFORMS.includes(filters.platform) ? filters.platform : filters.platform === "All" ? "" : "none";

  const load = useCallback(
    () =>
      platform === "none"
        ? Promise.resolve().then(() => setD({ connections: [], posts: [] }))
        : api.posts({ account: filters.account, platform, from: range.from, to: range.to }).then((r) => (setD(r), setError("")), (e) => setError(e.message)),
    [filters.account, platform, range.from, range.to]
  );
  useEffect(() => {
    load();
  }, [load]);
  // while an account is being read, look again every 5 seconds
  const reading = d?.connections?.some((c) => c.reading);
  useEffect(() => {
    if (!reading) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [reading, load]);

  const refresh = async () => {
    setBusy(true);
    try {
      const days = Math.ceil((Date.now() - Date.parse(range.from)) / 86400000) + 1;
      await api.refreshPosts({ account: filters.account, platform, days });
      setTimeout(load, 1500);
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };

  // Top / Low: against the middle (median) post of the same account + platform in this list
  const posts = useMemo(() => {
    const list = (d?.posts || []).filter((p) => type === "All" || p.type === type);
    const mid = {};
    for (const p of list) (mid[p.account + p.platform] ||= []).push(p.stats?.views || p.stats?.reach || 0);
    const m = Object.fromEntries(Object.entries(mid).map(([k, v]) => [k, median(v)]));
    return list.map((p) => {
      const v = p.stats?.views || p.stats?.reach || 0;
      const base = m[p.account + p.platform] || 0;
      const ratio = base ? v / base : 1;
      const count = mid[p.account + p.platform].length;
      return { ...p, eng: engagement(p), ratio, badge: count >= 3 && ratio >= 1.5 ? "top" : count >= 3 && ratio <= 0.5 ? "low" : "" };
    });
  }, [d, type]);
  const sorted = useMemo(() => {
    const by = {
      views: (p) => p.stats?.views || p.stats?.reach || 0,
      interactions: (p) => p.stats?.interactions || 0,
      engagement: (p) => p.eng,
      growth: (p) => p.growth?.views || 0,
      newest: (p) => Date.parse(p.publishedAt),
      weakest: (p) => -p.ratio,
    }[sort];
    return [...posts].sort((a, b) => by(b) - by(a));
  }, [posts, sort]);
  const types = ["All", ...new Set((d?.posts || []).map((p) => p.type).filter(Boolean))];
  const best = [...posts].filter((p) => p.badge === "top" || posts.length < 6).sort((a, b) => b.ratio - a.ratio).slice(0, 3);
  const worst = [...posts].filter((p) => p.badge === "low").sort((a, b) => a.ratio - b.ratio).slice(0, 3);
  const grew = [...posts].filter((p) => (p.growth?.views || 0) > 0).sort((a, b) => b.growth.views - a.growth.views).slice(0, 3);
  const total = (k) => posts.reduce((n, p) => n + (p.stats?.[k] || 0), 0);
  const avgEng = posts.length ? posts.reduce((n, p) => n + p.eng, 0) / posts.length : 0;

  return (
    <>
      <PageHeader eyebrow="Analytics" title="Posts" subtitle="Every post, reel and video of the connected accounts — which did best, which did not, and which are growing now">
        <FilterBar filters={filters} setFilters={setFilters} />
      </PageHeader>

      <Card style={{ marginBottom: 18 }}>
        <div style={s.bar}>
          <Select
            label="Published"
            value={period}
            onChange={setPeriod}
            options={[{ value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" }, { value: "90", label: "Last 90 days" }, ...months.map((m) => ({ value: m, label: fmtDate(m) }))]}
          />
          <Select label="Sort" value={sort} onChange={setSort} options={SORTS} />
          {types.length > 2 && (
            <div style={s.block}>
              <span style={s.lab}>Type</span>
              <Tabs value={type} onChange={setType} options={types.map((t) => ({ value: t, label: t }))} />
            </div>
          )}
          <button type="button" style={s.refresh} disabled={busy || reading} onClick={refresh}>{reading ? "Reading…" : "↻ Refresh now"}</button>
        </div>
        <div style={s.conns}>
          {(d?.connections || []).map((c) => (
            <span key={c.account + c.platform} style={{ ...s.conn, ...(c.postsError ? s.connBad : {}) }} title={c.postsError || ""}>
              <span style={{ ...s.dot, background: PLATFORM_COLORS[c.platform] }} />
              <b>{c.account}</b> {c.platform} · {c.reading ? "reading now…" : c.postsError ? c.postsError : `updated ${ago(c.postsAt)}`}
            </span>
          ))}
          {d && !d.connections.length && <span style={s.muted}>{platform === "none" ? "Post-wise numbers come from connected Instagram, Facebook and YouTube accounts." : "No connected account here. Connect one under Connections."}</span>}
        </div>
        {error && <p style={s.error}>{error}</p>}
      </Card>

      {!d ? (
        <p style={s.muted}>Loading…</p>
      ) : !posts.length ? (
        <Card><p style={s.empty}>{reading ? "Reading the posts from the accounts… this can take a minute the first time." : "No posts published in this period."}</p></Card>
      ) : (
        <>
          <div style={s.sum}>
            <div style={s.sumBox}><span>Posts</span><b style={s.sumNum}>{posts.length}</b></div>
            <div style={s.sumBox}><span>Views</span><b style={s.sumNum}>{fmt(total("views"))}</b></div>
            <div style={s.sumBox}><span>Interactions</span><b style={s.sumNum}>{fmt(total("interactions"))}</b></div>
            <div style={s.sumBox}><span>Avg engagement</span><b style={s.sumNum}>{avgEng.toFixed(1)}%</b></div>
          </div>

          <div style={s.highlights}>
            <Highlight title="Best posts" note="far above the account's usual post" color={theme.green} list={best} value={(p) => `${p.ratio.toFixed(1)}× usual views`} />
            <Highlight title="Weakest posts" note="far below the account's usual post" color={theme.red} list={worst} value={(p) => `${Math.round(p.ratio * 100)}% of usual views`} empty="No post fell far below usual 🎉" />
            <Highlight title="Grew most in 7 days" note="new views since a week ago" color="#0ea5e9" list={grew} value={(p) => `+${fmt(p.growth.views)} views`} empty="Growth shows after the posts are read on two different days." />
          </div>

          <div style={s.grid}>
            {sorted.map((p) => <PostCard key={p.id} p={p} />)}
          </div>
        </>
      )}
    </>
  );
}

function Highlight({ title, note, color, list, value, empty = "Not enough posts to say yet." }) {
  return (
    <Card style={{ padding: 16 }}>
      <div style={{ ...s.hTitle, color }}>{title}</div>
      <div style={s.hNote}>{note}</div>
      {!list.length ? (
        <p style={s.hEmpty}>{empty}</p>
      ) : (
        list.map((p) => (
          <a key={p.id} href={p.link} target="_blank" rel="noopener noreferrer" style={s.hRow}>
            <Thumb p={p} size={42} />
            <span style={s.hText}>
              <b style={s.hCap}>{p.caption || p.type}</b>
              <small>{p.account} · {p.platform} · {fmtDate(new Date(p.publishedAt).toISOString().slice(0, 10))}</small>
            </span>
            <span style={{ ...s.hVal, color }}>{value(p)}</span>
          </a>
        ))
      )}
    </Card>
  );
}

function Thumb({ p, size }) {
  const [bad, setBad] = useState(false);
  return p.thumbnail && !bad ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={p.thumbnail} alt="" onError={() => setBad(true)} style={{ ...s.thumb, width: size, height: size }} />
  ) : (
    <span style={{ ...s.thumb, width: size, height: size, background: PLATFORM_COLORS[p.platform] + "22", color: PLATFORM_COLORS[p.platform] }}>{p.type?.[0] || "P"}</span>
  );
}

function PostCard({ p }) {
  const st = p.stats || {};
  const cells = [
    ["Views", st.views],
    ["Reach", st.reach],
    ["Likes", st.likes],
    ["Comments", st.comments],
    ["Shares", st.shares],
    ["Saves", st.saves],
    ["Clicks", st.clicks],
    ["Watch time", st.watchTime !== undefined ? `${st.watchTime} h` : undefined],
  ].filter(([, v]) => v !== undefined && v !== null);
  return (
    <div style={{ ...s.card, ...(p.badge === "top" ? s.cardTop : p.badge === "low" ? s.cardLow : {}) }}>
      <div style={s.cardHead}>
        <Thumb p={p} size={64} />
        <div style={s.meta}>
          <span style={s.who}><span style={{ ...s.dot, background: PLATFORM_COLORS[p.platform] }} />{p.account} · {p.platform}</span>
          <span style={s.when}>{p.type} · {fmtDate(new Date(p.publishedAt).toISOString().slice(0, 10))}</span>
          {p.badge === "top" && <span style={{ ...s.badge, background: theme.greenSoft, color: theme.green }}>▲ Top · {p.ratio.toFixed(1)}× usual</span>}
          {p.badge === "low" && <span style={{ ...s.badge, background: theme.redSoft, color: theme.red }}>▼ Low · {Math.round(p.ratio * 100)}% of usual</span>}
        </div>
      </div>
      <p style={s.caption}>{p.caption || <i style={{ color: theme.faint }}>No caption</i>}</p>
      <div style={s.cells}>
        {cells.map(([k, v]) => (
          <div key={k} style={s.cell}><span style={s.cellLab}>{k}</span><b style={s.cellNum}>{typeof v === "number" ? fmt(v) : v}</b></div>
        ))}
      </div>
      <div style={s.foot}>
        <span>Engagement <b>{p.eng.toFixed(1)}%</b></span>
        {p.growth ? <span style={{ color: p.growth.views > 0 ? theme.green : theme.muted }} title={`since ${fmtDate(p.growth.since)}`}>{p.growth.views > 0 ? "+" : ""}{fmt(p.growth.views)} views in {p.growth.days} day{p.growth.days === 1 ? "" : "s"}</span> : <span style={s.mutedSmall}>growth: after the next daily read</span>}
        {p.link && <a href={p.link} target="_blank" rel="noopener noreferrer" style={s.open}>Open ↗</a>}
      </div>
    </div>
  );
}

const s = {
  bar: { display: "flex", alignItems: "flex-end", gap: 14, flexWrap: "wrap" },
  block: { display: "flex", flexDirection: "column", gap: 6 },
  lab: { fontSize: 11, fontWeight: 700, color: theme.faint, textTransform: "uppercase", letterSpacing: 0.8 },
  refresh: { marginLeft: "auto", border: `1px solid ${theme.border}`, background: theme.glassSoft, padding: "10px 14px", borderRadius: 12, fontWeight: 600, fontSize: 13, color: theme.primary, cursor: "pointer" },
  conns: { display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 },
  conn: { display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: theme.muted, background: "rgba(45,106,95,0.06)", padding: "5px 10px", borderRadius: 999 },
  connBad: { background: theme.redSoft, color: theme.red },
  dot: { width: 8, height: 8, borderRadius: "50%", display: "inline-block" },
  error: { color: theme.red, fontSize: 13, margin: "10px 0 0" },
  muted: { color: theme.muted, fontSize: 13 },
  mutedSmall: { color: theme.faint, fontSize: 11.5 },
  empty: { color: theme.muted, textAlign: "center", padding: "30px 0", margin: 0 },
  sum: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12, marginBottom: 18 },
  sumBox: { background: theme.glass, border: `1px solid ${theme.glassBorder}`, borderRadius: 18, padding: "14px 18px", display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5, color: theme.muted, boxShadow: theme.shadow },
  sumNum: { fontSize: 24, fontWeight: 800, color: theme.text },
  highlights: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(320px, 100%), 1fr))", gap: 14, marginBottom: 18 },
  hTitle: { fontWeight: 800, fontSize: 15 },
  hNote: { fontSize: 11.5, color: theme.faint, marginBottom: 10 },
  hEmpty: { fontSize: 12.5, color: theme.muted, margin: "6px 0" },
  hRow: { display: "flex", alignItems: "center", gap: 10, padding: "7px 0", borderTop: `1px solid ${theme.border}`, textDecoration: "none", color: theme.text },
  hText: { display: "flex", flexDirection: "column", minWidth: 0, flex: 1, fontSize: 12.5 },
  hCap: { display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" },
  hVal: { fontSize: 12, fontWeight: 700, whiteSpace: "nowrap" },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(300px, 100%), 1fr))", gap: 14 },
  card: { background: theme.glass, border: `1px solid ${theme.glassBorder}`, borderRadius: 20, padding: 16, display: "flex", flexDirection: "column", gap: 10, boxShadow: theme.shadow },
  cardTop: { boxShadow: `inset 3px 0 0 ${theme.green}, ${theme.shadow}` },
  cardLow: { boxShadow: `inset 3px 0 0 ${theme.red}, ${theme.shadow}` },
  cardHead: { display: "flex", gap: 12, alignItems: "flex-start" },
  thumb: { borderRadius: 12, objectFit: "cover", flex: "none", display: "grid", placeItems: "center", fontWeight: 800, background: "#e9f2ee" },
  meta: { display: "flex", flexDirection: "column", gap: 4, minWidth: 0 },
  who: { display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 700, color: theme.text },
  when: { fontSize: 12, color: theme.muted },
  badge: { alignSelf: "flex-start", fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999 },
  caption: { margin: 0, fontSize: 13, color: theme.text, lineHeight: 1.45, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", minHeight: 38 },
  cells: { display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6 },
  cell: { background: "rgba(45,106,95,0.05)", borderRadius: 10, padding: "6px 8px", display: "flex", flexDirection: "column", gap: 1, fontSize: 10.5, color: theme.faint },
  cellLab: { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  cellNum: { fontSize: 13.5, fontWeight: 800, color: theme.text, whiteSpace: "nowrap" },
  foot: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 12, color: theme.muted, borderTop: `1px solid ${theme.border}`, paddingTop: 8 },
  open: { marginLeft: "auto", color: theme.primary, fontWeight: 700, textDecoration: "none" },
};
