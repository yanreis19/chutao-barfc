import { esc } from "../domain/utils.js";
import { isMatchLocked } from "../domain/league.js";
import { renderTeamLogo } from "./team-logo.js";

function formatPickCell(pick, ev, hidden) {
  if (hidden) return `<span class="h2h-locked" title="Oculto até a bola rolar (sigilo ativo)">🔒 Oculto</span>`;
  if (!pick) return `<span class="delta same">—</span>`;
  const scoreTxt = `<strong>${esc(pick.home)}×${esc(pick.away)}</strong>`;
  if (!ev) return scoreTxt;
  const icon = ev.type === "cravada" ? "🎯" : ev.type === "vencedor" ? "✅" : "❌";
  return `<span class="h2h-pick status-${ev.type}">${scoreTxt} <small>${icon} +${ev.points}</small></span>`;
}

export function renderHeadToHeadView({
  users,
  userA,
  userB,
  activeRound,
  teamsById,
  data,
  privacy = false,
  h2hSource = "studio",
  hasGroupOption = false,
}) {
  const el = document.getElementById("h2h-panel");
  if (!el) return;

  const sourceToggle = hasGroupOption
    ? `<div class="chart-mode-pills" id="h2h-source-pills" role="group" aria-label="Fonte do duelo">
         <button type="button" class="filter-pill ${h2hSource === "studio" ? "active" : ""}" data-h2h-source="studio">🎙️ Apresentadores</button>
         <button type="button" class="filter-pill ${h2hSource === "group" ? "active" : ""}" data-h2h-source="group">👥 Participantes</button>
       </div>`
    : "";

  if (users.length < 2) {
    el.innerHTML = `
      ${sourceToggle ? `<div class="h2h-controls">${sourceToggle}</div>` : ""}
      <div class="empty-state">
        <div class="empty-icon">⚔️</div>
        <div class="empty-title">Crie pelo menos 2 participantes</div>
        <div class="empty-sub">Com dois ou mais participantes ${h2hSource === "group" ? "no grupo" : "no bolão"}, você pode comparar palpites jogo a jogo aqui.</div>
      </div>
    `;
    return;
  }

  const optsFor = (selectedId) => users
    .map((u) => `<option value="${esc(u.id)}" ${u.id === selectedId ? "selected" : ""}>${esc(u.name)}</option>`)
    .join("");

  const { matches = [], summary } = data;
  const rowsHtml = matches.length
    ? matches.map(({ match: m, pickA, pickB, evA, evB }) => {
        const h = teamsById[m.home] || { id: m.home, name: m.home };
        const a = teamsById[m.away] || { id: m.away, name: m.away };
        const locked = isMatchLocked(m);
        const mask = Boolean(privacy && !locked);
        const off = m.score?.regular;
        const offTxt = locked && off?.home != null && off?.away != null
          ? `<span class="h2h-official">${off.home}×${off.away}</span>`
          : `<span class="delta same">vs</span>`;
        const isDiff = !mask && pickA && pickB && (String(pickA.home) !== String(pickB.home) || String(pickA.away) !== String(pickB.away));
        return `
          <tr class="${isDiff ? "h2h-diff" : ""}">
            <td class="h2h-cell">${formatPickCell(pickA, evA, mask)}</td>
            <td class="h2h-match-cell">
              <div class="h2h-match">
                <span class="h2h-team home">${esc(h.id)}${renderTeamLogo(h, "sm")}</span>
                ${offTxt}
                <span class="h2h-team away">${renderTeamLogo(a, "sm")}${esc(a.id)}</span>
              </div>
            </td>
            <td class="h2h-cell">${formatPickCell(pickB, evB, mask)}</td>
          </tr>
        `;
      }).join("")
    : `<tr><td colspan="3" class="h2h-empty">Sem partidas para comparar nesta rodada.</td></tr>`;

  el.innerHTML = `
    <div class="h2h-controls">
      ${sourceToggle}
      <div class="h2h-selectors">
        <select id="h2h-user-a" aria-label="Participante A">${optsFor(userA?.id)}</select>
        <span class="vs">VS</span>
        <select id="h2h-user-b" aria-label="Participante B">${optsFor(userB?.id)}</select>
      </div>
    </div>

    <div class="h2h-scoreboard">
      <div class="h2h-score-side">
        <span class="h2h-name">${esc(userA?.name || "")}</span>
        <span class="h2h-big">${summary.aPts} <small>pts</small></span>
        <span class="h2h-sub">🎯 ${summary.aCravadas} • Vit. ${summary.aWins}</span>
      </div>
      <div class="h2h-center">
        <span class="h2h-round-tag">${activeRound}ª Rodada</span>
        <span class="h2h-sub">${summary.diffs} palpite(s) diferente(s)</span>
        <span class="h2h-sub">${summary.ties} empate(s)</span>
      </div>
      <div class="h2h-score-side away">
        <span class="h2h-name">${esc(userB?.name || "")}</span>
        <span class="h2h-big">${summary.bPts} <small>pts</small></span>
        <span class="h2h-sub">🎯 ${summary.bCravadas} • Vit. ${summary.bWins}</span>
      </div>
    </div>

    <div class="table-wrap">
      <table class="data-table h2h-table">
        <thead>
          <tr>
            <th>${esc(userA?.name || "A")}</th>
            <th>Confronto</th>
            <th>${esc(userB?.name || "B")}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
}
