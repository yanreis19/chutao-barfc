import { esc } from "../domain/utils.js";
import { getActiveZones, zoneClass } from "../domain/league.js";
import { renderTeamLogo } from "./team-logo.js";

export function renderStandingsView({
  competition,
  table,
  officialPosById,
  view,
  zonePreset,
  clubFilter,
  showProbs,
  probs,
  simCount,
  roundMatchesCount,
  activeRound,
  simulatedRoundMatches,
  standingsMode = "simulated",
}) {
  const rules = competition.rules || {};
  const hasTurnSplit = Boolean(rules.turnSplitRound);
  const presetKeys = Object.keys(rules.zonePresets || {});
  const zones = getActiveZones(competition, zonePreset);
  const primaryZoneLabel = zonePreset || rules.defaultZonePreset || "Zonas";

  const filtersEl = document.getElementById("standings-filters");
  if (filtersEl) {
    const viewButtons = [
      ["all", "Geral"],
      ...(hasTurnSplit ? [["turno1", "1º Turno"], ["turno2", "2º Turno"]] : []),
      ["home", "Mandante"],
      ["away", "Visitante"],
    ]
      .map(([k, label]) => `<button type="button" class="filter-pill ${view === k ? "active" : ""}" data-view="${k}">${label}</button>`)
      .join("");

    const modeButtons =
      `<span style="display:inline-flex;gap:4px;" role="group" aria-label="Modo da classificação">` +
      `<button type="button" class="filter-pill ${standingsMode === "simulated" ? "active" : ""}" data-mode="simulated" title="Resultados oficiais somados aos palpites do participante ativo">🧮 Simulada</button>` +
      `<button type="button" class="filter-pill ${standingsMode === "official" ? "active" : ""}" data-mode="official" title="Apenas resultados reais/oficiais (ignora palpites)">📋 Oficial</button>` +
      `</span>`;

    const presetButtons = presetKeys.length
      ? `<span style="margin-left:auto;display:inline-flex;gap:4px;" id="slot-filters" role="group" aria-label="Faixas de classificação">` +
        presetKeys.map((pk) => `<button type="button" class="filter-pill ${pk === zonePreset ? "active" : ""}" data-preset="${esc(pk)}">${esc(pk)}</button>`).join("") +
        `</span>`
      : "";
    filtersEl.innerHTML = viewButtons + modeButtons + presetButtons;
  }

  const legendEl = document.getElementById("standings-legend");
  if (legendEl) {
    legendEl.innerHTML = zones
      .map((z) => `<div class="legend-item"><span class="legend-dot" style="background:var(${esc(z.colorVar || "--bar-lime")})"></span> ${esc(z.label)}</div>`)
      .join("");
  }

  const thead = document.getElementById("standings-head");
  if (thead) {
    thead.innerHTML =
      `<tr>` +
      `<th scope="col" title="Posição">#</th>` +
      `<th scope="col" title="Variação em relação à classificação oficial">Δ</th>` +
      `<th scope="col" class="left">Equipe</th>` +
      `<th scope="col" title="Pontos">Pts</th><th scope="col" title="Jogos">J</th><th scope="col" title="Vitórias">V</th>` +
      `<th scope="col" title="Empates">E</th><th scope="col" title="Derrotas">D</th><th scope="col" title="Gols Pró">GP</th>` +
      `<th scope="col" title="Gols Contra">GC</th><th scope="col" title="Saldo de Gols">SG</th><th scope="col" title="Aproveitamento">%</th>` +
      `<th scope="col" title="Últimos 5 jogos">Ú5</th>` +
      (showProbs ? `<th scope="col" title="Chance de título (Monte Carlo)">% Tít</th><th scope="col" title="Chance de ${esc(primaryZoneLabel)}">% ${esc(primaryZoneLabel)}</th><th scope="col" title="Chance de Z-4">% Z-4</th>` : "") +
      `</tr>`;
  }

  const tableEl = thead?.closest ? thead.closest("table") : null;
  if (tableEl?.classList) tableEl.classList.toggle("compact-probs", Boolean(showProbs));

  const palpiteLabel = simulatedRoundMatches === 1 ? "1 palpite" : `${simulatedRoundMatches} palpites`;
  document.getElementById("sim-status").textContent = standingsMode === "official"
    ? `Classificação oficial (sem palpites)`
    : `${simCount} de ${roundMatchesCount} jogos na ${activeRound}ª rodada (${palpiteLabel})` +
      (showProbs && probs ? ` • Monte Carlo (${probs.iterations}×)` : "");

  document.getElementById("standings-body").innerHTML = table.map((t, i) => {
    const pos = i + 1;
    const diff = (officialPosById[t.id] || t.basePos) - pos;
    let deltaHtml = `<td class="delta same">—</td>`;
    if (diff > 0) deltaHtml = `<td class="delta up">▲${diff}</td>`;
    else if (diff < 0) deltaHtml = `<td class="delta down">▼${Math.abs(diff)}</td>`;

    const badge = t.tag === "C"
      ? `<span class="badge badge-c" title="Campeão antecipado">C</span>`
      : t.tag === "R"
      ? `<span class="badge badge-r" title="Rebaixado matematicamente">R</span>`
      : "";

    const sgStr = t.sg > 0 ? `+${t.sg}` : `${t.sg}`;
    const formArr = t.form || [];
    let thermoHtml = "";
    if (formArr.length >= 3) {
      let winStreak = 0;
      for (let k = formArr.length - 1; k >= 0 && formArr[k] === "V"; k--) winStreak++;
      let dryStreak = 0;
      for (let k = formArr.length - 1; k >= 0 && formArr[k] !== "V"; k--) dryStreak++;
      if (winStreak >= 3) thermoHtml = `<span class="form-thermo hot" title="Em arrancada: ${winStreak} vitórias seguidas">🔥</span>`;
      else if (dryStreak >= 4) thermoHtml = `<span class="form-thermo cold" title="Sob pressão: ${dryStreak} jogos sem vencer">🧊</span>`;
    }
    const formHtml = formArr.length
      ? `<span class="form-list">${formArr.map((r) => `<span class="form-dot form-${r}" title="${r === "V" ? "Vitória" : r === "E" ? "Empate" : "Derrota"}">${r}</span>`).join("")}${thermoHtml}</span>`
      : `<span class="delta same">—</span>`;
    const isClubSelected = clubFilter === t.id;
    const p = probs?.byTeam?.[t.id];
    const heatCell = (pct, colorRgb) => {
      const alpha = pct >= 1 ? Math.min(0.32, Math.max(0.05, pct / 260)) : 0;
      const style = alpha > 0 ? ` style="background:rgba(${colorRgb},${alpha.toFixed(2)})"` : "";
      return `<td${style}>${pct.toFixed(1)}%</td>`;
    };
    const probCells = showProbs
      ? (p
          ? `${heatCell(p.titlePct, "245,158,11")}${heatCell(p.libPct, "56,189,248")}${heatCell(p.z4Pct, "251,113,133")}`
          : `<td>—</td><td>—</td><td>—</td>`)
      : "";
    const curZone = zoneClass(pos, zones);
    const nextZone = i < table.length - 1 ? zoneClass(pos + 1, zones) : curZone;
    const cutClass = curZone !== nextZone ? "zone-cut" : "";
    return `
      <tr class="clickable ${curZone} ${cutClass} ${t.playedSim ? "updated" : ""} ${isClubSelected ? "active-user" : ""}" data-team-id="${esc(t.id)}" title="Clique para ver a agenda de ${esc(t.name)}">
        <td class="pos-cell">${pos}</td>
        ${deltaHtml}
        <td class="left team-name"><span class="team-cell">${renderTeamLogo(t, "sm")}<span>${esc(t.name)}${badge}</span></span></td>
        <td class="pts">${t.pts}</td>
        <td>${t.j}</td>
        <td>${t.v}</td>
        <td>${t.e}</td>
        <td>${t.d}</td>
        <td>${t.gp}</td>
        <td>${t.gc}</td>
        <td>${sgStr}</td>
        <td>${t.aprov.toFixed(1)}%</td>
        <td>${formHtml}</td>
        ${probCells}
      </tr>
    `;
  }).join("");
}
