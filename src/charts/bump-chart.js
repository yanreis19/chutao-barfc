import { hasECharts, mountChart, disposeChart, getChartThemeTokens } from "./chart-adapter.js";
import { computeBolaoPositionSeries } from "./chart-data.js";
import { renderEvolutionChartView } from "../components/evolution-chart.js";

export function renderEvolutionSmartView({ evolution, mode = "points" }) {
  const panel = document.getElementById("evolution-panel");
  if (!panel) return;

  const { rounds = [], series = [] } = evolution || {};
  if (!rounds.length || !series.length || !hasECharts()) {
    disposeChart("evolution");
    renderEvolutionChartView({ evolution });
    if (rounds.length && series.length && !hasECharts()) {
      panel.insertAdjacentHTML(
        "afterbegin",
        `<div class="chart-mode-row"><span class="chart-fallback-note">Modo offline SVG (Apache ECharts indisponível)</span></div>`
      );
    }
    return;
  }

  const isBump = mode === "position";
  const tokens = getChartThemeTokens();
  const bump = isBump ? computeBolaoPositionSeries(evolution) : null;
  const sourceSeries = isBump ? bump.series : series;

  panel.innerHTML = `
    <div class="evolution-wrap">
      <div class="chart-mode-row">
        <span class="chart-kicker">${isBump ? "🏁 Corrida por Posição (Bump Chart)" : "📈 Pontos Acumulados"}</span>
        <div class="chart-mode-pills" id="evo-mode-pills" role="group" aria-label="Modo do gráfico">
          <button type="button" class="filter-pill ${!isBump ? "active" : ""}" data-evo-mode="points">Pontos</button>
          <button type="button" class="filter-pill ${isBump ? "active" : ""}" data-evo-mode="position">Posição (Bump)</button>
        </div>
      </div>
      <div id="echarts-evolution-canvas" class="echarts-box"></div>
    </div>
  `;

  const canvas = document.getElementById("echarts-evolution-canvas");
  const option = {
    animationDuration: 550,
    backgroundColor: "transparent",
    textStyle: { fontFamily: tokens.fontBody, color: tokens.textPrimary },
    tooltip: {
      trigger: "axis",
      renderMode: "richText",
      backgroundColor: tokens.tooltipBg,
      borderColor: tokens.tooltipBorder,
      textStyle: { color: tokens.textPrimary, fontSize: 12 },
    },
    grid: { top: 20, right: 98, bottom: 32, left: 46 },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: rounds.map((r) => `R${r}`),
      axisLabel: { color: tokens.textMuted, fontWeight: 600 },
      axisLine: { lineStyle: { color: tokens.grid } },
    },
    yAxis: isBump
      ? {
          type: "value",
          inverse: true,
          min: 1,
          max: Math.max(2, sourceSeries.length),
          interval: 1,
          axisLabel: { color: tokens.textMuted, formatter: "{value}º", fontWeight: 700 },
          splitLine: { lineStyle: { color: tokens.grid } },
        }
      : {
          type: "value",
          minInterval: 1,
          axisLabel: { color: tokens.textMuted, fontWeight: 600 },
          splitLine: { lineStyle: { color: tokens.grid } },
        },
    series: sourceSeries.map((s) => ({
      name: s.name,
      type: "line",
      smooth: 0.35,
      symbolSize: 8,
      lineStyle: { width: 3, color: s.color },
      itemStyle: { color: s.color },
      endLabel: {
        show: true,
        color: tokens.textPrimary,
        fontWeight: 700,
        fontSize: 11,
        formatter: isBump ? (p) => `${p.value}º ${s.name}` : (p) => `${s.name} (${p.value})`,
      },
      data: isBump ? s.positions : s.points,
    })),
  };

  mountChart("evolution", canvas, option);
}
