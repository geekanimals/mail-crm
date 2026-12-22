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
import PeriodChart from "@/components/insights/PeriodChart";
import RangeMovers from "@/components/insights/RangeMovers";
import MissingNote from "@/components/insights/MissingNote";
import { useData } from "@/components/insights/DataProvider";
import { comboChanges, endOf, filterRows, groupCompare, likeForLike, listPeriods, periodTotals } from "@/lib/insights/calc";
import { CORE_METRICS, PLATFORM_COLORS, metricFor, metricsFor, theme } from "@/lib/insights/constants";
import { fmtDate, fmtPct, fmtRange, fmtShort, fmtValue } from "@/lib/insights/format";
import { change } from "@/lib/insights/calc";
import { useColumns } from "@/lib/columns";

export default function ComparePage() {
  const { rows, accountColors } = useData();
  const [filters, setFilters] = useState({ account: "All", platform: "All" });
  const [mode, setMode] = useState("week");
  const [prevPick, setPrev] = useState("");
  const [curPick, setCur] = useState("");
  const [cols, setCols] = useState(CORE_METRICS.map((m) => m.key));
  const [metric, setMetric] = useState("views");
  const periodKey = (p) => `p_${String(p).toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 50)}`;
  const [by, setBy] = useState("platform");
  const [split, setSplit] = useState("total"); // the all-periods chart: total, or by platform / account
  const [todayIso] = useState(() => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)); // India date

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
  // tick chips above the period table: Account always shows; each period and the change can be ticked on or off
  const periodCols = useColumns("insights-periods", [{ k: "account", label: "Account · Platform", must: true }, ...between.map((p) => ({ k: periodKey(p), label: shortLabel(p) })), { k: "change", label: "Change" }]);
  const onP = periodCols.show;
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
  // the last period picked is still running (this month / this week): its numbers are not complete yet
  const unfinished = to && (mode === "month" ? todayIso.startsWith(to) : endOf(rows, to) >= todayIso) ? label(to) : "";
  const shownMetrics = metricsFor(filters.platform).filter((m) => cols.includes(m.key));

  return (
    <>
      <PageHeader eyebrow="Analytics" title="Compare" subtitle="Pick a range of weeks or months: every one in between is compared">
        <FilterBar filters={filters} setFilters={setFilters} />
      </PageHeader>

      <Card style={{ marginBottom: 18 }}>
        <div style={s.pickers}>
          <div style={s.pickBlock}>
            <span style={s.pickLabel}>Compare</span>
            <Tabs
              value={mode}
              onChange={changeMode}
              options={[
                { value: "week", label: "Weeks" },
                { value: "month", label: "Months" },
              ]}
            />
          </div>
          {mode === "week" && (
            <>
              <div style={s.quick}>
                <Select label="Quick: every week of" value={monthOfRange} onChange={pickMonth} options={[{ value: "", label: "Choose a month…" }, ...months.map((m) => ({ value: m, label: fmtDate(m) }))]} />
              </div>
              <span style={s.or}>or pick</span>
            </>
          )}
          <div style={s.range}>
            <Select label={`From ${word}`} value={prev} onChange={setPrev} options={options} />
            <span style={s.arrow}>→</span>
            <Select label={`To ${word}`} value={cur} onChange={setCur} options={options} />
            <button type="button" style={s.swap} onClick={() => (setPrev(cur), setCur(prev))} title="Swap the first and the last">
              ⇄
            </button>
          </div>
        </div>
        <div style={s.summary}>
          <span style={s.count}>{between.length} {word}{between.length === 1 ? "" : "s"}</span>
          <span>
            {label(from)} → {label(to)} · the cards and the charts below compare <b>{shortLabel(from)}</b> with <b>{shortLabel(to)}</b>
            {mode === "month" ? ". Monthly values are added up across the month; the follower / subscriber total is the latest number of the month." : "."}
          </span>
        </div>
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
          <>
          <div style={{ marginTop: 16 }}>{periodCols.picker}</div>
          <div style={s.tableWrap}>
            <table style={s.table}>
              <thead>
                <tr>
                  <th style={{ ...s.th, textAlign: "left" }}>Account · Platform</th>
                  {between.map((p) => onP(periodKey(p)) && <th key={p} style={s.th}>{shortLabel(p)}</th>)}
                  {onP("change") && <th style={s.th}>{shortLabel(from)} → {shortLabel(to)}</th>}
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
                        return onP(periodKey(between[i])) && <td key={i} style={{ ...s.td, color: !i || !d ? theme.text : d < 0 ? theme.red : theme.green }}>{v ? fmtValue(metric, v) : "—"}</td>;
                      })}
                      {onP("change") && <td style={{ ...s.td, fontWeight: 700, color: pct === null ? theme.green : pct < 0 ? theme.red : pct > 0 ? theme.green : theme.muted }}>{fmtPct(pct)}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
      </Card>

      <Card
        title="Who went up, who dropped"
        subtitle={`${metricFor(metric, filters.platform).full} for every account and platform, over every ${word} from ${label(from)} to ${label(to)} · biggest drop first`}
        right={<Select value={metric} onChange={setMetric} options={metricsFor(filters.platform).map((m) => ({ value: m.key, label: m.full }))} />}
        style={{ marginBottom: 18 }}
      >
        <RangeMovers data={data} mode={mode} periods={between} labelOf={shortLabel} word={word} metric={metric} platform={filters.platform} unfinished={unfinished} />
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
  pickers: { display: "flex", alignItems: "flex-end", gap: 18, flexWrap: "wrap" },
  pickBlock: { display: "flex", flexDirection: "column", gap: 6 },
  pickLabel: { fontSize: 11, fontWeight: 700, color: theme.faint, textTransform: "uppercase", letterSpacing: 0.8 },
  quick: { minWidth: 190 },
  or: { fontSize: 12, color: theme.faint, marginBottom: 12 },
  range: { display: "flex", alignItems: "flex-end", gap: 10, flexWrap: "wrap", padding: "10px 12px", borderRadius: 16, background: "rgba(45,106,95,0.05)", border: `1px solid ${theme.border}` },
  arrow: { marginBottom: 10, fontSize: 18, color: theme.primary, fontWeight: 700 },
  summary: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginTop: 14, fontSize: 12.5, color: theme.muted },
  count: { background: theme.primarySoft, color: theme.primary, fontWeight: 700, padding: "3px 10px", borderRadius: 999, fontSize: 12 },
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
    padding: "10px 13px",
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
