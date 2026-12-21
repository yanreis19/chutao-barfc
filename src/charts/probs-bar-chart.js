import { hasECharts, mountChart, disposeChart, getChartThemeTokens } from "./chart-adapter.js";

export function renderProbsBarChartView(containerEl, bars = [], mode = "title") {
  if (!containerEl) return;
  if (!hasECharts() || !bars.length) {
    disposeChart("probs");
    containerEl.innerHTML = `<div class="empty-state"><div class="empty-icon">📊</div><div class="empty-title">Calculando probabilidades...</div><div class="empty-sub">Execute a simulação Monte Carlo para visualizar as barras animadas.</div></div>`;
    return;
  }

  const tokens = getChartThemeTokens();
  const ordered = [...bars].reverse();
  const barFallback = mode === "z4" ? "#fb7185" : mode === "lib" ? "#38bdf8" : "#f59e0b";

  mountChart("probs", containerEl, {
    animationDuration: 550,
    backgroundColor: "transparent",
    tooltip: {
      trigger: "axis",
      renderMode: "richText",
      axisPointer: { type: "shadow" },
      backgroundColor: tokens.tooltipBg,
      borderColor: tokens.tooltipBorder,
      textStyle: { color: tokens.textPrimary, fontSize: 12 },
      valueFormatter: (v) => `${Number(v).toFixed(1)}%`,
    },
    grid: { top: 10, right: 56, bottom: 20, left: 112 },
    xAxis: {
      type: "value",
      max: Math.max(20, Math.ceil(Math.max(...ordered.map((b) => b.value), 10) / 10) * 10),
      axisLabel: { color: tokens.textMuted, formatter: "{value}%" },
      splitLine: { lineStyle: { color: tokens.grid } },
    },
    yAxis: {
      type: "category",
      data: ordered.map((b) => b.name),
      axisLabel: { color: tokens.textPrimary, fontWeight: 700, fontSize: 12 },
      axisLine: { lineStyle: { color: tokens.grid } },
    },
    series: [
      {
        type: "bar",
        barMaxWidth: 22,
        data: ordered.map((b) => ({
          value: b.value,
          itemStyle: {
            color: b.color || barFallback,
            borderRadius: [0, 6, 6, 0],
          },
        })),
        label: {
          show: true,
          position: "right",
          color: tokens.textPrimary,
          fontFamily: tokens.fontDisplay,
          fontWeight: 700,
          fontSize: 14,
          formatter: (p) => `${Number(p.value).toFixed(1)}%`,
        },
      },
    ],
  });
}
