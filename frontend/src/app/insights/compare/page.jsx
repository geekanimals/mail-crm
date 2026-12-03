"use client";

// Compare weeks or months: every week / month from the first one picked to the last one, side by side,
// and the first against the last (cards, who went up / dropped, table)
import { useState } from "react";
import PageHeader from "@/components/insights/PageHeader";
import FilterBar from "@/components/insights/FilterBar";
import StatCard from "@/components/insights/StatCard";
import Card from "@/components/insights/Card";
import ChangeTable from "@/components/insights/ChangeTable";
import ChipToggle from "@/components/insights/ChipToggle";
import Select from "@/components/insights/Select";
import Tabs from "@/components/insights/Tabs";
import CompareBars from "@/components/insights/CompareBars";
import UpDownChart from "@/components/insights/UpDownChart";
import ColumnCompare from "@/components/insights/ColumnCompare";
import PeriodChart from "@/components/insights/PeriodChart";
import MissingNote from "@/components/insights/MissingNote";
import { useData } from "@/components/insights/DataProvider";
import { comboChanges, endOf, filterRows, groupCompare, likeForLike, listPeriods, periodTotals } from "@/lib/insights/calc";
import { CORE_METRICS, PLATFORM_COLORS, metricFor, metricsFor, theme } from "@/lib/insights/constants";
import { fmtDate, fmtPct, fmtRange, fmtShort, fmtValue } from "@/lib/insights/format";
import { change } from "@/lib/insights/calc";

export default function ComparePage() {
  const { rows, accountColors } = useData();
  const [filters, setFilters] = useState({ account: "All", platform: "All" });
  const [mode, setMode] = useState("week");
  const [prevPick, setPrev] = useState("");
  const [curPick, setCur] = useState("");
  const [cols, setCols] = useState(CORE_METRICS.map((m) => m.key));
  const [metric, setMetric] = useState("views");
  const [by, setBy] = useState("platform");
  const [split, setSplit] = useState("total"); // the all-periods chart: total, or by platform / account

  const data = filterRows(rows, filters);
  const periods = listPeriods(rows, mode);

  // Default: last two periods (used until the user picks something valid)
  // Default: the last 4 weeks / the last 3 months (used until the user picks something valid)
  const cur = periods.includes(curPick) ? curPick : periods.at(-1) || "";
  const prev = periods.includes(prevPick) ? prevPick : periods.at(mode === "week" ? -4 : -3) || periods[0] || "";

  const changeMode = (m) => {
    setMode(m);
    setPrev("");
    setCur("");
  };

  const label = (p) => (mode === "week" ? fmtRange(p, endOf(rows, p)) : fmtDate(p));
  const shortLabel = (p) => (mode === "week" ? `${Number(p.slice(8))} – ${fmtShort(endOf(rows, p))}` : fmtDate(p));
  // every period from the first picked to the last picked (in order, whichever way they were picked)
  const [from, to] = prev <= cur ? [prev, cur] : [cur, prev];
  const between = periods.filter((p) => p >= from && p <= to);
  // week mode: one month's weeks at once
  const months = [...new Set(periods.map((p) => p.slice(0, 7)))].reverse();
  const pickMonth = (m) => {
    const ws = periods.filter((p) => p.startsWith(m));
    if (!ws.length) return;
    setPrev(ws[0]);
    setCur(ws.at(-1));
  };
  const monthOfRange = mode === "week" && from.slice(0, 7) === to.slice(0, 7) && periods.filter((p) => p.startsWith(from.slice(0, 7))).every((p) => between.includes(p)) ? from.slice(0, 7) : "";
  const groupNames = split === "total" ? [] : [...new Set(data.map((r) => r[split]))].sort();
  const series = between.map((p) => {
    const inP = data.filter((r) => (mode === "week" ? r.week === p : r.week.startsWith(p)));
    const groups = {};
    groupNames.forEach((g) => (groups[g] = periodTotals(inP.filter((r) => r[split] === g), mode, p)[metric] || 0));
    return { key: p, label: shortLabel(p), total: periodTotals(inP, mode, p)[metric] || 0, groups };
  });
  // the table under it: every account + platform, one column per period
  const combos = [...new Set(data.map((r) => r.account + "|" + r.platform))].sort();
  const table = combos
    .map((c) => {
      const [account, platform] = c.split("|");
      const own = data.filter((r) => r.account === account && r.platform === platform);
      return { account, platform, values: between.map((p) => periodTotals(own, mode, p)[metric] || 0) };
    })
    .filter((x) => x.values.some(Boolean));
  const options = [...periods].reverse().map((p) => ({ value: p, label: label(p) }));
  // Only pairs uploaded for the current period are compared (missing ones are listed above)
  const { rows: cmp, missing } = likeForLike(data, mode, prev, cur);
  const prevT = periodTotals(cmp, mode, prev);
  const curT = periodTotals(cmp, mode, cur);
  const word = mode === "week" ? "week" : "month";
  const shownMetrics = metricsFor(filters.platform).filter((m) => cols.includes(m.key));

  return (
    <>
      <PageHeader eyebrow="Analytics" title="Compare" subtitle="Pick a range of weeks or months: every one in between is compared">
        <FilterBar filters={filters} setFilters={setFilters} />
      </PageHeader>

      <Card style={{ marginBottom: 18 }}>
        <div style={s.pickers}>
          <Tabs
            value={mode}
            onChange={changeMode}
            options={[
              { value: "week", label: "Weeks" },
              { value: "month", label: "Months" },
            ]}
          />
          {mode === "week" && (
            <Select label="Every week of" value={monthOfRange} onChange={pickMonth} options={[{ value: "", label: "Choose a month…" }, ...months.map((m) => ({ value: m, label: fmtDate(m) }))]} />
          )}
          <Select label={`From ${word}`} value={prev} onChange={setPrev} options={options} />
          <span style={s.vs}>TO</span>
          <Select label={`To ${word}`} value={cur} onChange={setCur} options={options} />
          <button type="button" style={s.swap} onClick={() => (setPrev(cur), setCur(prev))} title="Swap the two periods">
            ⇄ Swap
          </button>
        </div>
        <p style={s.note}>
          {between.length} {word}s compared: every {word} from {label(from)} to {label(to)}. The cards and the charts further down compare the first with the last.
          {mode === "month" ? " Monthly values are summed across the month. Total Followers uses the latest number available in that month." : ""}
        </p>
      </Card>

      <MissingNote missing={missing} periodLabel={label(cur)} />

      <div style={s.stats}>
        {shownMetrics.map((m) => (
          <StatCard key={m.key} compact={!m.core} metric={m.key} platform={filters.platform} prev={prevT[m.key]} cur={curT[m.key]} prevLabel={label(prev)} />
        ))}
      </div>

      <Card
        title={`Every ${word}: ${label(from)} to ${label(to)}`}
        subtitle={`${metricFor(metric, filters.platform).full} for each ${word}, and the change from the ${word} before`}
        right={
          <div style={s.chartControls}>
            <Select value={metric} onChange={setMetric} options={metricsFor(filters.platform).map((m) => ({ value: m.key, label: m.full }))} />
            <Tabs
              value={split}
              onChange={setSplit}
              options={[
                { value: "total", label: "Total" },
                { value: "platform", label: "Platform" },
                { value: "account", label: "Account" },
              ]}
            />
          </div>
        }
        style={{ marginBottom: 18 }}
      >
        <PeriodChart periods={series} metric={metric} groupNames={groupNames} colors={split === "platform" ? PLATFORM_COLORS : accountColors} />
        {table.length > 0 && between.length > 1 && (
          <div style={s.tableWrap}>
            <table style={s.table}>
              <thead>
                <tr>
                  <th style={{ ...s.th, textAlign: "left" }}>Account · Platform</th>
                  {between.map((p) => <th key={p} style={s.th}>{shortLabel(p)}</th>)}
                  <th style={s.th}>{shortLabel(from)} → {shortLabel(to)}</th>
                </tr>
              </thead>
              <tbody>
                {table.map((x) => {
                  const pct = change(x.values[0], x.values.at(-1));
                  return (
                    <tr key={x.account + x.platform}>
                      <td style={{ ...s.td, textAlign: "left", fontWeight: 600 }}>{x.account} · <span style={{ color: theme.muted, fontWeight: 500 }}>{x.platform}</span></td>
                      {x.values.map((v, i) => {
                        const d = i ? v - x.values[i - 1] : 0;
                        return <td key={i} style={{ ...s.td, color: !i || !d ? theme.text : d < 0 ? theme.red : theme.green }}>{v ? fmtValue(metric, v) : "—"}</td>;
                      })}
                      <td style={{ ...s.td, fontWeight: 700, color: pct === null ? theme.green : pct < 0 ? theme.red : pct > 0 ? theme.green : theme.muted }}>{fmtPct(pct)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card
        title="Who went up, who dropped"
        subtitle={`${metricFor(metric, filters.platform).full} for every account and platform · ${label(prev)} vs ${label(cur)} · biggest drop first`}
        right={<Select value={metric} onChange={setMetric} options={metricsFor(filters.platform).map((m) => ({ value: m.key, label: m.full }))} />}
        style={{ marginBottom: 18 }}
      >
        <ColumnCompare list={comboChanges(cmp, mode, prev, cur)} metric={metric} prevLabel={label(prev)} curLabel={label(cur)} prevShort={shortLabel(prev)} curShort={shortLabel(cur)} />
      </Card>

      <Card
        title={`${label(prev)} vs ${label(cur)}`}
        subtitle="Side-by-side comparison — see exactly what went up and what went down"
        right={
          <div style={s.chartControls}>
            <Select value={metric} onChange={setMetric} options={metricsFor(filters.platform).map((m) => ({ value: m.key, label: m.full }))} />
            <Tabs
              value={by}
              onChange={setBy}
              options={[
                { value: "platform", label: "Platform" },
                { value: "account", label: "Account" },
              ]}
            />
          </div>
        }
        style={{ marginBottom: 18 }}
      >
        <div style={s.chartGrid}>
          <div>
            <div style={s.chartTitle}>{metricFor(metric, filters.platform).full} by {by}</div>
            <CompareBars
              items={groupCompare(cmp, by, mode, prev, cur, metric)}
              colors={by === "platform" ? PLATFORM_COLORS : accountColors}
              metric={metric}
              prevLabel={label(prev)}
              curLabel={label(cur)}
            />
          </div>
          <div>
            <div style={s.chartTitle}>% change per account and platform</div>
            <UpDownChart list={comboChanges(cmp, mode, prev, cur)} metric={metric} />
          </div>
        </div>
      </Card>

      <Card
        title={`Account + Platform wise: ${label(prev)} → ${label(cur)}`}
        subtitle="Choose which metrics to show in the table"
      >
        <div style={{ marginBottom: 16 }}>
          <ChipToggle value={cols} onChange={setCols} options={metricsFor(filters.platform).map((m) => ({ value: m.key, label: m.label, color: m.color }))} />
        </div>
        <ChangeTable list={comboChanges(cmp, mode, prev, cur)} metrics={shownMetrics} />
      </Card>
    </>
  );
}

const s = {
  pickers: { display: "flex", alignItems: "flex-end", gap: 14, flexWrap: "wrap" },
  vs: {
    marginBottom: 6,
    width: 34,
    height: 34,
    borderRadius: 999,
    background: theme.gradient,
    color: "#fff",
    display: "grid",
    placeItems: "center",
    fontWeight: 800,
    fontSize: 11,
  },
  swap: {
    border: `1px solid ${theme.border}`,
    background: theme.glassSoft,
    padding: "10px 14px",
    borderRadius: 12,
    fontWeight: 600,
    fontSize: 13,
    color: theme.text,
    cursor: "pointer",
  },
  note: { margin: "14px 0 0", fontSize: 12.5, color: theme.muted },
  chartControls: { display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" },
  chartGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(420px, 100%), 1fr))", gap: 28 },
  chartTitle: { fontSize: 12, fontWeight: 700, color: theme.faint, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 12 },
  tableWrap: { overflowX: "auto", marginTop: 18, borderTop: `1px solid ${theme.border}`, paddingTop: 12 },
  table: { width: "100%", borderCollapse: "collapse", fontSize: 12.5 },
  th: { padding: "8px 10px", fontSize: 11, fontWeight: 700, color: theme.faint, textTransform: "uppercase", letterSpacing: 0.6, textAlign: "right", whiteSpace: "nowrap", borderBottom: `1px solid ${theme.border}` },
  td: { padding: "8px 10px", textAlign: "right", whiteSpace: "nowrap", borderBottom: "1px solid rgba(20,50,44,0.06)" },
  stats: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(220px, 100%), 1fr))", gap: 14, marginBottom: 18 },
};
