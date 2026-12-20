import { esc } from "../domain/utils.js";

export function renderEvolutionChartView({ evolution }) {
  const el = document.getElementById("evolution-panel");
  if (!el) return;

  const { rounds = [], series = [] } = evolution || {};
  if (!rounds.length || !series.length) {
    el.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📈</div>
        <div class="empty-title">Sem rodadas encerradas ainda</div>
        <div class="empty-sub">Assim que os primeiros jogos oficiais terminarem, o gráfico mostrará a corrida rodada a rodada entre os participantes.</div>
      </div>
    `;
    return;
  }

  const width = 760;
  const height = 270;
  const pad = { top: 20, right: 26, bottom: 34, left: 42 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxPts = Math.max(3, ...series.flatMap((s) => s.points));
  const yStep = maxPts <= 10 ? 2 : maxPts <= 25 ? 5 : Math.ceil(maxPts / 5 / 5) * 5;
  const yMax = Math.ceil(maxPts / yStep) * yStep;

  const xFor = (idx) => rounds.length === 1
    ? pad.left + plotW / 2
    : pad.left + (idx / (rounds.length - 1)) * plotW;
  const yFor = (val) => pad.top + plotH - (val / yMax) * plotH;

  let grid = "";
  for (let v = 0; v <= yMax; v += yStep) {
    const y = yFor(v).toFixed(1);
    grid += `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" class="chart-grid" />`;
    grid += `<text x="${pad.left - 8}" y="${Number(y) + 4}" text-anchor="end" class="chart-axis">${v}</text>`;
  }

  const xLabels = rounds.map((r, i) => {
    // Evita sobreposição quando houver muitas rodadas.
    const stride = rounds.length > 18 ? 3 : rounds.length > 10 ? 2 : 1;
    if (i % stride !== 0 && i !== rounds.length - 1) return "";
    return `<text x="${xFor(i).toFixed(1)}" y="${height - 10}" text-anchor="middle" class="chart-axis">R${r}</text>`;
  }).join("");

  const lines = series.map((s) => {
    const coords = s.points.map((p, i) => `${xFor(i).toFixed(1)},${yFor(p).toFixed(1)}`);
    const dots = s.points.map((p, i) =>
      `<circle cx="${xFor(i).toFixed(1)}" cy="${yFor(p).toFixed(1)}" r="3.6" fill="${s.color}" class="chart-dot"><title>${esc(s.name)} • ${rounds[i]}ª Rodada: ${p} pts</title></circle>`
    ).join("");
    return `
      <g>
        ${rounds.length > 1 ? `<polyline fill="none" stroke="${s.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" points="${coords.join(" ")}" />` : ""}
        ${dots}
      </g>
    `;
  }).join("");

  const legend = series
    .map((s) => {
      const last = s.points[s.points.length - 1] ?? 0;
      return `<span class="chart-legend-item"><span class="legend-dot" style="background:${s.color}"></span>${esc(s.name)} <strong>${last}</strong></span>`;
    })
    .join("");

  el.innerHTML = `
    <div class="evolution-wrap">
      <svg viewBox="0 0 ${width} ${height}" class="evolution-svg" role="img" aria-label="Evolução de pontos acumulados por rodada">
        ${grid}
        ${xLabels}
        ${lines}
      </svg>
      <div class="chart-legend">${legend}</div>
    </div>
  `;
}
