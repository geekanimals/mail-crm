"use client";

// Who went up, who dropped — over the whole range picked (every week / month from the first to the last).
// Top: the range in one line for the chosen metric (total, average per period, start → end, average growth).
// Below: one row per account + platform: a small bar per period, first → last, change, total and average growth.
import { useState } from "react";
import { PLATFORM_COLORS, metricFor, theme } from "@/lib/insights/constants";
import { change, periodTotals } from "@/lib/insights/calc";
import { fmtMetric, fmtPct, fmtValue } from "@/lib/insights/format";
import { useColumns } from "@/lib/columns";

// tick chips above the table (Account always shows)
const RM_COLS = [
  { k: "account", label: "Account · Platform", must: true },
  { k: "trend", label: "Trend" },
  { k: "first", label: "First" },
  { k: "last", label: "Last" },
  { k: "change", label: "Change" },
  { k: "total", label: "Total / at the end" },
  { k: "growth", label: "Avg growth" },
];

const FILTERS = [
  { value: "all", label: "All" },
  { value: "down", label: "▼ Dropped" },
  { value: "up", label: "▲ Grew" },
];
// average growth per period: in numbers (the average change from one period to the next) and in % (the steady,
// compound rate that takes the first number to the last one).
// Big one-off spikes don't distort it the way an average of the % changes would. A period that is still running is left out.
const avgGrowth = (vals, skipLast) => {
  const v = skipLast && vals.length > 2 ? vals.slice(0, -1) : vals;
  const i = v.findIndex((x) => x > 0);
  const last = v.at(-1);
  const steps = v.length - 1 - i;
  if (i < 0 || steps < 1) return null;
  return { pct: last > 0 ? (Math.pow(last / v[i], 1 / steps) - 1) * 100 : null, per: (last - v[i]) / steps };
};

// data: filtered rows; periods: keys in the range (in order); labelOf: short label; word: "week" | "month"
export default function RangeMovers({ data, mode, periods, labelOf, word, metric, platform, unfinished }) {
  const [show, setShow] = useState("all");
  const cols = useColumns("insights-movers", RM_COLS);
  const on = cols.show;
  const m = metricFor(metric, platform);
  const n = periods.length;
  if (!n) return <div style={s.empty}>No data for this selection</div>;

  const combos = [...new Set(data.map((r) => r.account + "|" + r.platform))].sort();
  const rows = combos
    .map((c) => {
      const [account, platform] = c.split("|");
      const own = data.filter((r) => r.account === account && r.platform === platform);
      const vals = periods.map((p) => periodTotals(own, mode, p)[metric] || 0);
      const first = vals[0];
      const last = vals.at(-1);
      const total = m.snapshot ? last : vals.reduce((a, b) => a + b, 0);
      return { account, platform, vals, first, last, total, diff: last - first, pct: change(first, last), growth: avgGrowth(vals, Boolean(unfinished)) };
    })
    .filter((x) => x.vals.some(Boolean))
    .sort((a, b) => (a.pct ?? Infinity) - (b.pct ?? Infinity)); // biggest drop first

  // the whole range, everyone together
  const sumVals = periods.map((_, i) => rows.reduce((t, x) => t + x.vals[i], 0));
  const start = sumVals[0];
  const end = sumVals.at(-1);
  const rangeTotal = m.snapshot ? end : sumVals.reduce((a, b) => a + b, 0);
  const g = avgGrowth(sumVals, Boolean(unfinished));
  const show2 = (v) => (m.snapshot ? fmtMetric(metric, v) : fmtValue(metric, v));
  const signed = (v) => `${v < 0 ? "−" : "+"}${show2(Math.abs(m.money ? v : Math.round(v)))}`;
  const firstL = labelOf(periods[0]);
  const lastL = labelOf(periods.at(-1));
  const grow = (gr) => (gr === null ? "—" : `${signed(gr.per)}${gr.pct === null ? "" : ` (${fmtPct(gr.pct)})`}`);
  const tone = (v) => (v === null || v === undefined ? theme.text : v < 0 ? theme.red : v > 0 ? theme.green : theme.text);

  const downs = rows.filter((x) => x.diff < 0);
  const ups = rows.filter((x) => x.diff > 0);
  const shown = show === "down" ? downs : show === "up" ? ups : rows;
  const max = Math.max(1, ...rows.flatMap((x) => x.vals));

  return (
    <div>
      <div style={s.summary}>
        <div style={s.sumItem}>
          <span style={s.sumLabel}>{m.snapshot ? `${m.label} at the end` : `Total ${m.label.toLowerCase()}`}</span>
          <b style={s.sumValue} title={fmtMetric(metric, rangeTotal)}>{show2(rangeTotal)}</b>
          <span style={s.sumSub}>{firstL} → {lastL} · {n} {word}{n === 1 ? "" : "s"}</span>
        </div>
        <div style={s.sumItem}>
          <span style={s.sumLabel}>{m.snapshot ? "Gained in the range" : `Average per ${word}`}</span>
          <b style={s.sumValue}>{m.snapshot ? `${end - start < 0 ? "−" : "+"}${fmtMetric(metric, Math.abs(end - start))}` : show2(m.money ? rangeTotal / n : Math.round(rangeTotal / n))}</b>
          <span style={s.sumSub}>{m.snapshot ? `${fmtMetric(metric, start)} → ${fmtMetric(metric, end)}` : `${firstL}: ${show2(start)} → ${lastL}: ${show2(end)}`}</span>
        </div>
        <div style={s.sumItem}>
          <span style={s.sumLabel}>Change: {firstL} → {lastL}</span>
          <b style={{ ...s.sumValue, color: tone(end - start) }}>{signed(end - start)}</b>
          <span style={{ ...s.sumSub, color: tone(end - start), fontWeight: 700 }}>{fmtPct(change(start, end))}</span>
        </div>
        <div style={s.sumItem}>
          <span style={s.sumLabel}>Average growth per {word}</span>
          <b style={{ ...s.sumValue, color: tone(g?.per) }}>{g === null ? "—" : signed(g.per)}</b>
          <span style={s.sumSub}>
            {g?.pct !== null && g?.pct !== undefined && <b style={{ color: tone(g.pct) }}>{fmtPct(g.pct)} per {word} · </b>}
            from {firstL} to {unfinished && n > 2 ? `the last finished ${word}` : lastL}
          </span>
        </div>
      </div>
      {unfinished && <p style={s.note}>{unfinished} is not finished yet, so its numbers (and the change into it) are lower than they will be.</p>}

      <div style={s.top}>
        <div style={s.pills}>
          <span style={{ ...s.pill, background: theme.redSoft, color: theme.red }}>▼ {downs.length} dropped</span>
          <span style={{ ...s.pill, background: theme.greenSoft, color: theme.green }}>▲ {ups.length} grew</span>
        </div>
        <div style={s.filters}>
          {FILTERS.map((f) => (
            <button key={f.value} type="button" onClick={() => setShow(f.value)} style={{ ...s.filter, ...(show === f.value ? s.filterOn : {}) }}>
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {!shown.length ? (
        <div style={s.empty}>Nothing {show === "down" ? "dropped" : "grew"} in this range</div>
      ) : (
        <>
        {cols.picker}
        <div style={s.wrap}>
          <table style={s.table}>
            <thead>
              <tr>
                <th style={{ ...s.th, textAlign: "left" }}>Account · Platform</th>
                {on("trend") && <th style={{ ...s.th, textAlign: "left" }}>Every {word}</th>}
                {on("first") && <th style={s.th}>{firstL}</th>}
                {on("last") && <th style={s.th}>{lastL}</th>}
                {on("change") && <th style={s.th}>Change</th>}
                {on("total") && <th style={s.th}>{m.snapshot ? "At the end" : "Total"}</th>}
                {on("growth") && <th style={s.th}>Avg growth / {word}</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((x) => {
                const down = x.diff < 0;
                return (
                  <tr key={x.account + x.platform}>
                    <td style={{ ...s.td, textAlign: "left" }}>
                      <b style={{ color: theme.text }}>{x.account}</b>
                      <span style={s.plat}>
                        <span style={{ ...s.dot, background: PLATFORM_COLORS[x.platform] || theme.primary }} />
                        {x.platform}
                        {metricFor(metric, x.platform).label !== m.label && <span style={s.word}>· {metricFor(metric, x.platform).label}</span>}
                      </span>
                    </td>
                    {on("trend") && <td style={{ ...s.td, textAlign: "left" }}>
                      <div style={s.spark} title={periods.map((p, i) => `${labelOf(p)}: ${fmtMetric(metric, x.vals[i])}`).join("\n")}>
                        {x.vals.map((v, i) => (
                          <span key={i} style={{ ...s.sparkBar, height: Math.max(v ? 3 : 1, (v / max) * 34), background: i === x.vals.length - 1 ? (down ? theme.red : theme.green) : "#9cc7bb" }} />
                        ))}
                      </div>
                    </td>}
                    {on("first") && <td style={s.td}>{show2(x.first)}</td>}
                    {on("last") && <td style={{ ...s.td, fontWeight: 700, color: theme.text }}>{show2(x.last)}</td>}
                    {on("change") && <td style={s.td}>
                      <span style={{ ...s.pct, color: down ? theme.red : x.diff ? theme.green : theme.muted, background: down ? theme.redSoft : x.diff ? theme.greenSoft : "#e9f2ee" }}>
                        {signed(x.diff)} ({fmtPct(x.pct)})
                      </span>
                    </td>}
                    {on("total") && <td style={s.td}>{show2(x.total)}</td>}
                    {on("growth") && <td style={{ ...s.td, color: x.growth === null ? theme.muted : tone(x.growth.per), fontWeight: 600 }}>{grow(x.growth)}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}

const s = {
  summary: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))", gap: 16, marginBottom: 14 },
  sumItem: { background: "rgba(255,255,255,0.6)", border: `1px solid ${theme.border}`, borderRadius: 18, padding: "16px 18px", display: "flex", flexDirection: "column", gap: 6 },
  sumLabel: { fontSize: 12, fontWeight: 600, color: theme.muted },
  sumValue: { fontSize: 24, color: theme.text, letterSpacing: -0.3 },
  sumSub: { fontSize: 12, color: theme.muted, lineHeight: 1.45 },
  note: { margin: "0 0 14px", fontSize: 12.5, color: "#9a6700", background: "rgba(234,179,8,0.12)", padding: "8px 12px", borderRadius: 10 },
  top: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", margin: "8px 0 12px" },
  pills: { display: "flex", gap: 8, flexWrap: "wrap" },
  pill: { fontSize: 12, fontWeight: 700, padding: "4px 11px", borderRadius: 999 },
  filters: { display: "flex", gap: 4, padding: 4, borderRadius: 12, background: "rgba(45,106,95,0.06)" },
  filter: { border: "none", background: "transparent", padding: "6px 12px", borderRadius: 9, fontSize: 12.5, fontWeight: 600, color: theme.muted, cursor: "pointer" },
  filterOn: { background: "#fff", color: theme.text, boxShadow: "0 1px 4px rgba(20,50,44,0.1)" },
  wrap: { overflowX: "auto" },
  table: { width: "100%", borderCollapse: "collapse", fontSize: 13 },
  th: { padding: "10px 12px", fontSize: 11, fontWeight: 700, color: theme.faint, textTransform: "uppercase", letterSpacing: 0.6, textAlign: "right", whiteSpace: "nowrap", borderBottom: `1px solid ${theme.border}` },
  td: { padding: "12px", textAlign: "right", whiteSpace: "nowrap", borderBottom: "1px solid rgba(20,50,44,0.06)", color: theme.muted, verticalAlign: "middle" },
  plat: { display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: theme.muted, marginTop: 3 },
  dot: { width: 8, height: 8, borderRadius: 99 },
  word: { color: theme.faint },
  spark: { display: "flex", alignItems: "flex-end", gap: 3, height: 36, minWidth: 80 },
  sparkBar: { width: 7, borderRadius: 2 },
  pct: { fontSize: 12, fontWeight: 700, padding: "3px 9px", borderRadius: 999 },
  empty: { padding: "30px 0", textAlign: "center", color: theme.muted, fontSize: 14 },
};
