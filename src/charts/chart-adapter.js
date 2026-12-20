const chartInstances = new Map();

export function hasECharts() {
  return typeof globalThis.echarts?.init === "function";
}

export function getChartThemeTokens() {
  const isDark = globalThis.document?.documentElement?.getAttribute?.("data-theme") !== "light";
  return {
    isDark,
    textPrimary: isDark ? "#f2f6f7" : "#16242a",
    textMuted: isDark ? "#8aa0a8" : "#516972",
    grid: isDark ? "rgba(255,255,255,0.08)" : "rgba(22,36,42,0.12)",
    tooltipBg: isDark ? "#132025" : "#ffffff",
    tooltipBorder: isDark ? "rgba(187,206,0,0.45)" : "rgba(31,50,57,0.25)",
    fontDisplay: "'Barlow Condensed', 'Inter', system-ui, sans-serif",
    fontBody: "'Inter', system-ui, sans-serif",
  };
}

export function disposeChart(key) {
  const inst = chartInstances.get(key);
  if (inst && typeof inst.dispose === "function") {
    try {
      inst.dispose();
    } catch {
      // Ignora erro ao descartar instância já removida
    }
  }
  chartInstances.delete(key);
}

export function mountChart(key, el, option) {
  if (!hasECharts() || !el) return null;
  let inst = chartInstances.get(key);
  if (inst && inst.getDom?.() !== el) {
    disposeChart(key);
    inst = null;
  }
  if (!inst) {
    inst = globalThis.echarts.init(el, null, { renderer: "canvas" });
    chartInstances.set(key, inst);
  }
  inst.setOption(option, { notMerge: true });
  inst.resize?.();
  return inst;
}

export function resizeAllCharts() {
  chartInstances.forEach((inst) => {
    try {
      inst.resize?.();
    } catch {
      // Ignora resize de canvas desconectado
    }
  });
}

if (typeof globalThis.window?.addEventListener === "function") {
  globalThis.window.addEventListener("resize", () => resizeAllCharts());
}
