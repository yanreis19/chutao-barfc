import { hasECharts, mountChart, disposeChart, getChartThemeTokens } from "./chart-adapter.js";
import { resolveBroadcastClubColor } from "../domain/utils.js";

export function renderRadarChartView(containerEl, radarData) {
  if (!containerEl) return;
  if (!hasECharts() || !radarData) {
    disposeChart("radar");
    containerEl.innerHTML = `<div class="empty-state"><div class="empty-icon">🎯</div><div class="empty-title">Radar indisponível offline</div><div class="empty-sub">Carregue o app via servidor/GitHub Pages com Apache ECharts para visualizar o radar de confronto.</div></div>`;
    return;
  }

  const tokens = getChartThemeTokens();
  const hColor = resolveBroadcastClubColor(radarData.home.color, tokens.isDark, "#bbce00");
  const aColor = resolveBroadcastClubColor(radarData.away.color, tokens.isDark, "#38bdf8");
  const sameColor = hColor.toLowerCase() === aColor.toLowerCase();
  const finalAwayColor = sameColor ? "#38bdf8" : aColor;

  mountChart("radar", containerEl, {
    animationDuration: 550,
    backgroundColor: "transparent",
    legend: {
      bottom: 0,
      textStyle: { color: tokens.textPrimary, fontWeight: 700, fontSize: 12 },
      data: [radarData.home.name, radarData.away.name],
    },
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      backgroundColor: tokens.tooltipBg,
      borderColor: tokens.tooltipBorder,
      textStyle: { color: tokens.textPrimary, fontSize: 12 },
    },
    radar: {
      radius: "62%",
      center: ["50%", "46%"],
      indicator: radarData.indicators,
      axisName: { color: tokens.textPrimary, fontWeight: 700, fontSize: 11 },
      splitLine: { lineStyle: { color: tokens.grid } },
      splitArea: { areaStyle: { color: tokens.isDark ? ["rgba(255,255,255,0.02)", "transparent"] : ["rgba(22,36,42,0.03)", "transparent"] } },
      axisLine: { lineStyle: { color: tokens.grid } },
    },
    series: [
      {
        type: "radar",
        data: [
          {
            value: radarData.home.values,
            name: radarData.home.name,
            lineStyle: { width: 3, color: hColor },
            itemStyle: { color: hColor },
            areaStyle: { color: hColor, opacity: 0.24 },
          },
          {
            value: radarData.away.values,
            name: radarData.away.name,
            lineStyle: { width: 3, color: finalAwayColor },
            itemStyle: { color: finalAwayColor },
            areaStyle: { color: finalAwayColor, opacity: 0.22 },
          },
        ],
      },
    ],
  });
}
