import { DEFAULT_SCORING, esc } from "../domain/utils.js";
import { computeUserScoreboard } from "../domain/scoring.js";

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
    .map((row) => ({
      id: row.id,
      name: row.name,
      pts: row.pts,
      cravadas: row.cravadas,
      vencedores: row.vencedores,
      isoladas: row.isoladas,
      totalPicks: row.totalPicks,
      mediaPts: row.mediaPts,
    }));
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
  const bodyHtml = shownRows.map((r, i) => `
    <tr>
      <td>${medals[i] || `${i + 1}º`}</td>
      <td class="left"><strong>${esc(r.name)}</strong></td>
      <td class="pts">${Number(r.pts) || 0}</td>
      <td>${Number(r.cravadas) || 0}</td>
      <td>${Number(r.vencedores) || 0}</td>
      <td>${Number(r.isoladas) || 0}</td>
      <td>${Number(r.mediaPts ?? 0).toFixed(2).replace(".", ",")}</td>
      <td>${Number(r.totalPicks) || 0}</td>
    </tr>
  `).join("");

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
  `;
}
