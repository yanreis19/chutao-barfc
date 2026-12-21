import { DEFAULT_SCORING, esc, getMatchRegularGoals } from "../domain/utils.js";
import { isMatchLocked } from "../domain/league.js";
import { computeUserScoreboard, evaluatePick } from "../domain/scoring.js";
import { renderTeamLogo } from "./team-logo.js";

export function buildGroupLeaderboardRows({
  members = [],
  predictions = [],
  competition,
  scoringRules = null,
} = {}) {
  if (!competition) return [];
  const memberById = Object.fromEntries(members.map((m) => [m.id, m]));
  const predById = Object.fromEntries(predictions.map((p) => [p.id, p]));
  const ids = [...new Set([...Object.keys(memberById), ...Object.keys(predById)])];

  const users = ids.map((id) => ({
    id,
    name: String(memberById[id]?.displayName || predById[id]?.displayName || "Participante").slice(0, 48),
    picksByCompetition: predById[id]?.picksByCompetition || {},
  }));

  const compWithRules = scoringRules
    ? { ...competition, rules: { ...(competition.rules || {}), scoring: { ...DEFAULT_SCORING, ...scoringRules } } }
    : competition;

  return computeUserScoreboard(users, compWithRules, null)
    .slice(0, 100)
    .map(({ totalMatches, ...rest }) => rest);
}

export function renderGroupLeaderboardView({
  group = null,
  rows = [],
  source = "empty",
  updatedAt = "",
  loading = false,
  error = "",
  isAdmin = false,
  isTop10Only = false,
  tvMode = false,
  selectedMemberId = null,
  selectedMemberPicks = null,
  competition = null,
  activeRound = 1,
  teamsById = {},
  canViewOpenPicks = true,
} = {}) {
  if (!group) {
    return `
      <div class="empty-state">
        <div class="empty-icon">👥</div>
        <div class="empty-title">Nenhum grupo ativo selecionado</div>
        <div class="empty-sub">Abra <strong>⋮ Mais → 👥 Meus Grupos</strong> para criar ou entrar em um grupo por código de convite.</div>
      </div>
    `;
  }

  const shownRows = isTop10Only ? rows.slice(0, 10) : rows;
  const sourceLabel = source === "snapshot"
    ? "📌 Top 10 consolidado"
    : source === "live"
      ? "⚡ Cálculo sob demanda"
      : "Sem ranking publicado";
  const updatedLabel = updatedAt
    ? new Date(updatedAt).toLocaleString("pt-BR")
    : "";

  const headerHtml = tvMode
    ? `
      <div class="group-lb-head">
        <div>
          <span class="group-kicker">Ranking do Grupo</span>
          <div class="group-card-title">${esc(group.name)} <span class="group-chip">${esc(group.inviteCode)}</span></div>
        </div>
        <span class="group-lb-meta">${esc(sourceLabel)}${updatedLabel ? ` • ${esc(updatedLabel)}` : ""}</span>
      </div>
    `
    : `
      <div class="group-lb-head">
        <div>
          <div class="group-card-title">${esc(group.name)} <span class="group-chip">${esc(group.inviteCode)}</span></div>
          <div class="group-lb-meta">${esc(sourceLabel)}${updatedLabel ? ` • Atualizado em ${esc(updatedLabel)}` : ""}</div>
        </div>
        <div class="group-actions">
          <button type="button" class="btn btn-surface btn-icon" id="btn-group-lb-refresh" ${loading ? "disabled" : ""}>🔄 Atualizar ranking</button>
          ${isAdmin ? `<button type="button" class="btn btn-primary btn-icon" id="btn-group-lb-publish" ${loading || !rows.length ? "disabled" : ""}>📌 Consolidar Top 10</button>` : ""}
        </div>
      </div>
    `;

  const statusHtml = `
    ${loading ? `<div class="group-alert info">⏳ Carregando ranking do grupo...</div>` : ""}
    ${error ? `<div class="group-alert warn">⚠️ ${esc(error)}</div>` : ""}
  `;

  if (!shownRows.length) {
    return `${headerHtml}${statusHtml}
      <div class="empty-state">
        <div class="empty-icon">🏆</div>
        <div class="empty-title">Ainda não há dados no ranking</div>
        <div class="empty-sub">${group.hideOpenPicks ? "Este grupo oculta palpites abertos; peça para o admin consolidar o Top 10 ou clique em Atualizar ranking." : "Clique em Atualizar ranking ou salve seus palpites no modal Meus Grupos."}</div>
      </div>
    `;
  }

  const medals = ["🥇", "🥈", "🥉"];
  const canInspect = !tvMode && source === "live" && Boolean(competition);
  const bodyHtml = shownRows.map((r, i) => `
    <tr class="${canInspect ? "clickable" : ""}${selectedMemberId === r.id ? " active-user" : ""}" ${canInspect ? `data-member-id="${esc(r.id)}" title="Clique para ver os palpites de ${esc(r.name)}"` : ""}>
      <td>${medals[i] || `${i + 1}º`}</td>
      <td class="left"><strong>${esc(r.name)}</strong>${canInspect ? ` <small class="delta same">${selectedMemberId === r.id ? "▾" : "▸"}</small>` : ""}</td>
      <td class="pts">${Number(r.pts) || 0}</td>
      <td>${Number(r.cravadas) || 0}</td>
      <td>${Number(r.vencedores) || 0}</td>
      <td>${Number(r.isoladas) || 0}</td>
      <td>${Number(r.mediaPts ?? 0).toFixed(2).replace(".", ",")}</td>
      <td>${Number(r.totalPicks) || 0}</td>
    </tr>
  `).join("");

  let detailHtml = "";
  if (canInspect && selectedMemberId) {
    const memberRow = shownRows.find((r) => r.id === selectedMemberId);
    const compPicks = selectedMemberPicks?.[competition.id] || {};
    const roundMatches = (competition.matches || []).filter((m) => m.round === activeRound);
    const scoringRules = group.scoringRules || competition.rules?.scoring || DEFAULT_SCORING;
    const multByStage = competition.rules?.scoringMultiplierByStage || {};
    const pickRows = roundMatches.map((m) => {
      const h = teamsById[m.home] || { id: m.home, name: m.home };
      const a = teamsById[m.away] || { id: m.away, name: m.away };
      const locked = isMatchLocked(m);
      const masked = !canViewOpenPicks && !locked;
      const p = compPicks[m.id];
      const hasPick = p && p.home !== "" && p.away !== "";
      const off = getMatchRegularGoals(m);
      const offTxt = locked && off.home != null && off.away != null ? `${off.home}×${off.away}` : "—";
      const ev = evaluatePick(p, m, scoringRules, multByStage[m.stageId] ?? 1);
      const badge = ev
        ? `<span class="status-pill status-${ev.type}">${ev.type === "cravada" ? "🎯" : ev.type === "vencedor" ? "✅" : "❌"} +${ev.points}</span>`
        : masked
          ? `<span class="delta same">🔒 Oculto</span>`
          : `<span class="delta same">—</span>`;
      const pickTxt = masked ? "🔒" : (hasPick ? `<strong>${esc(p.home)}×${esc(p.away)}</strong>` : "—");
      return `
        <tr>
          <td class="left"><span class="h2h-match">${renderTeamLogo(h, "sm")} ${esc(h.id)} × ${esc(a.id)} ${renderTeamLogo(a, "sm")}</span></td>
          <td>${pickTxt}</td>
          <td>${esc(offTxt)}</td>
          <td>${badge}</td>
        </tr>
      `;
    }).join("");
    detailHtml = memberRow ? `
      <div class="group-section">
        <div class="group-lb-head">
          <div class="group-card-title">📋 Palpites de ${esc(memberRow.name)} • ${activeRound}ª Rodada</div>
          <button type="button" class="btn btn-surface btn-icon" id="btn-group-lb-close-detail">✕ Fechar</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th class="left">Confronto</th>
                <th>Palpite</th>
                <th>Oficial</th>
                <th>Pts</th>
              </tr>
            </thead>
            <tbody>${pickRows || `<tr><td colspan="4" class="delta same">Sem jogos nesta rodada.</td></tr>`}</tbody>
          </table>
        </div>
      </div>
    ` : "";
  }

  return `${headerHtml}${statusHtml}
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>#</th>
            <th class="left">Participante</th>
            <th>Pts</th>
            <th>🎯</th>
            <th>✅</th>
            <th>❌</th>
            <th>Média</th>
            <th>Palpites</th>
          </tr>
        </thead>
        <tbody>${bodyHtml}</tbody>
      </table>
    </div>
    ${detailHtml}
  `;
}
