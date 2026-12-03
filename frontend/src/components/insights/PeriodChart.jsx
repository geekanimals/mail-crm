"use client";

// Every week (or month) from the first to the last one picked, side by side: the weeks / months are written
// under the columns. One column per period (Total), or one per platform / account inside each period.
// Under each period: the change from the period before it.
import { theme } from "@/lib/insights/constants";
import { change } from "@/lib/insights/calc";
import { fmtMetric, fmtPct, fmtValue } from "@/lib/insights/format";

const HEIGHT = 240;
const TOTAL = "linear-gradient(180deg, #3f8a7b, #2d6a5f)";

// periods: [{ key, label, total, groups: { name: value } }]; groupNames: [] for Total
export default function PeriodChart({ periods, metric, groupNames = [], colors = {} }) {
  if (!periods.length) return <div style={s.empty}>No data for this selection</div>;
  const grouped = groupNames.length > 0;
  const max = Math.max(1, ...periods.flatMap((p) => (grouped ? groupNames.map((g) => p.groups[g] || 0) : [p.total])));
  const h = (v) => Math.max(v ? 3 : 0, (v / max) * HEIGHT);
  const colWidth = grouped ? Math.max(120, groupNames.length * 30 + 40) : 110;

  return (
    <div>
      {grouped && (
        <div style={s.legend}>
          {groupNames.map((g) => (
            <span key={g} style={s.legendItem}>
              <span style={{ ...s.swatch, background: colors[g] || theme.primary }} />
              {g}
            </span>
          ))}
        </div>
      )}
      <div style={s.scroll}>
        <div style={{ ...s.chart, minWidth: periods.length * (colWidth + 28) + 50 }}>
          {[0.25, 0.5, 0.75, 1].map((g) => (
            <div key={g} style={{ ...s.grid, bottom: 70 + HEIGHT * g }}>
              <span style={s.gridLabel}>{fmtValue(metric, max * g)}</span>
            </div>
          ))}
          {periods.map((p, i) => {
            const before = periods[i - 1];
            const pct = before ? change(before.total, p.total) : undefined;
            const down = pct !== undefined && pct !== null && pct < 0;
            return (
              <div key={p.key} style={{ ...s.group, flexBasis: colWidth }}>
                <div style={s.bars}>
                  {grouped ? (
                    groupNames.map((g) => (
                      <div key={g} style={s.barCol} title={`${p.label} · ${g}: ${fmtMetric(metric, p.groups[g] || 0)}`}>
                        <span style={s.valSmall}>{p.groups[g] ? fmtValue(metric, p.groups[g]) : ""}</span>
                        <div style={{ ...s.bar, width: 18, height: h(p.groups[g] || 0), background: colors[g] || theme.primary }} />
                      </div>
                    ))
                  ) : (
                    <div style={s.barCol} title={`${p.label}: ${fmtMetric(metric, p.total)}`}>
                      <span style={s.val}>{fmtValue(metric, p.total)}</span>
                      <div style={{ ...s.bar, height: h(p.total), background: TOTAL }} />
                    </div>
                  )}
                </div>
                <div style={s.label}>
                  <b style={s.period}>{p.label}</b>
                  {grouped && <span style={s.sub}>Total {fmtValue(metric, p.total)}</span>}
                  {pct !== undefined ? (
                    <span style={{ ...s.pct, color: down ? theme.red : pct ? theme.green : theme.muted, background: down ? theme.redSoft : pct ? theme.greenSoft : "#e9f2ee" }} title={`vs ${before.label}`}>
                      {fmtPct(pct)}
                    </span>
                  ) : (
                    <span style={s.first}>first</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const s = {
  legend: { display: "flex", gap: 14, flexWrap: "wrap", marginBottom: 12 },
  legendItem: { display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: theme.muted },
  swatch: { width: 11, height: 11, borderRadius: 3 },
  scroll: { overflowX: "auto", paddingBottom: 6 },
  chart: { position: "relative", display: "flex", alignItems: "flex-end", gap: 28, height: HEIGHT + 70 + 30, paddingLeft: 50 },
  grid: { position: "absolute", left: 50, right: 0, borderTop: "1px dashed rgba(20,50,44,0.08)" },
  gridLabel: { position: "absolute", left: -50, top: -8, width: 44, textAlign: "right", fontSize: 10.5, color: theme.faint },
  group: { flexGrow: 1, flexShrink: 0, display: "flex", flexDirection: "column", alignItems: "center", position: "relative", zIndex: 1 },
  bars: { display: "flex", alignItems: "flex-end", gap: 6, height: HEIGHT + 22 },
  barCol: { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", height: "100%" },
  val: { fontSize: 11.5, fontWeight: 700, color: theme.text, marginBottom: 5, whiteSpace: "nowrap" },
  valSmall: { fontSize: 9.5, fontWeight: 600, color: theme.muted, marginBottom: 3, whiteSpace: "nowrap", writingMode: "vertical-rl", transform: "rotate(180deg)" },
  bar: { width: 44, borderRadius: "8px 8px 3px 3px", transition: "height .4s ease" },
  label: { height: 70, display: "flex", flexDirection: "column", alignItems: "center", gap: 3, marginTop: 9, textAlign: "center" },
  period: { fontSize: 12.5, color: theme.text, whiteSpace: "nowrap" },
  sub: { fontSize: 11, color: theme.muted, whiteSpace: "nowrap" },
  pct: { fontSize: 11, fontWeight: 700, padding: "1px 8px", borderRadius: 999, whiteSpace: "nowrap" },
  first: { fontSize: 11, color: theme.faint },
  empty: { padding: "40px 0", textAlign: "center", color: theme.muted, fontSize: 14 },
};
