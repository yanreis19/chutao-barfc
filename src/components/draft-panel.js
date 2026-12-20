import { esc } from "../domain/utils.js";
import { findDuplicatePicks } from "../domain/scoring.js";
import { renderTeamLogo } from "./team-logo.js";

export function updateDraftDuplicateUIView({ users, competitionId, ctx, homeVal, awayVal }) {
  const alertEl = document.getElementById("draft-dup-alert");
  const queueEl = document.getElementById("draft-queue");
  if (!ctx.match || !ctx.turnUser || !alertEl) return;

  const h = String(homeVal ?? "").trim();
  const a = String(awayVal ?? "").trim();
  const dupUsers = (h !== "" && a !== "")
    ? findDuplicatePicks(users, competitionId, ctx.match.id, h, a, ctx.turnUser.id)
    : [];
  const dupNames = dupUsers.map((u) => u.name);

  if (dupNames.length) {
    alertEl.textContent = `⚠️ Palpite igual ao de ${dupNames.join(", ")} (${h}×${a})! Altere ou confirme se quiser repetir.`;
    alertEl.classList.remove("ok");
    alertEl.classList.add("open");
  } else {
    alertEl.textContent = "";
    alertEl.classList.remove("open", "ok");
  }

  if (queueEl) {
    const dupIds = new Set(dupUsers.map((u) => u.id));
    queueEl.querySelectorAll(".turn-chip").forEach((chip) => {
      chip.classList.toggle("dup-match", dupIds.has(chip.dataset.userId));
    });
  }
}

export function renderDraftPanelView({
  enabled,
  completed,
  matchIdx,
  stepIdx,
  activeRound,
  users,
  competitionId,
  teamsById,
  ctx,
}) {
  const btn = document.getElementById("btn-draft-mode");
  const panel = document.getElementById("draft-panel");
  if (!panel || !btn) return;

  btn.classList.toggle("btn-primary", enabled);
  btn.classList.toggle("btn-surface", !enabled);
  panel.classList.toggle("open", enabled);

  if (!enabled) {
    panel.innerHTML = "";
    return;
  }

  const { openMatches, match, queue, turnUser } = ctx;
  if (!openMatches.length) {
    panel.innerHTML = `
      <div class="draft-head">
        <span class="draft-kicker">🎙️ Modo Rodízio</span>
        <button class="btn btn-surface btn-icon" id="btn-draft-close">✕ Sair</button>
      </div>
      <div class="draft-alert open">Não há jogos futuros em aberto nesta rodada para palpitar.</div>
    `;
    return;
  }

  if (completed) {
    panel.innerHTML = `
      <div class="draft-head">
        <span class="draft-kicker">🎙️ Modo Rodízio • ${activeRound}ª Rodada</span>
        <button class="btn btn-surface btn-icon" id="btn-draft-close">✕ Sair</button>
      </div>
      <div class="draft-alert open ok">🎉 Rodízio concluído! Todos os participantes palpitaram nos ${openMatches.length} jogos desta rodada.</div>
      <div class="draft-actions">
        <button class="btn btn-surface" id="btn-draft-back">← Voltar ao último palpite</button>
        <button class="btn btn-primary" id="btn-draft-restart">↻ Recomeçar rodada</button>
      </div>
    `;
    return;
  }

  const h = teamsById[match.home] || { id: match.home || "?", name: match.home || "Mandante" };
  const a = teamsById[match.away] || { id: match.away || "?", name: match.away || "Visitante" };
  const turnPick = turnUser.picksByCompetition?.[competitionId]?.[match.id] || { home: "", away: "" };

  const queueHtml = queue.map((u, idx) => {
    const p = u.picksByCompetition?.[competitionId]?.[match.id];
    const hasPick = p && p.home !== "" && p.away !== "";
    const isCurrent = idx === stepIdx;
    const label = hasPick ? `${p.home}×${p.away}` : (isCurrent ? "agora" : "—");
    const cls = isCurrent ? "current" : (hasPick ? "done" : "");
    return `<span class="turn-chip ${cls}" data-user-id="${esc(u.id)}">${idx + 1}º ${esc(u.name)}: ${esc(label)}</span>`;
  }).join("");

  const singleUserWarn = users.length < 2
    ? `<div class="draft-alert open">Dica: crie pelo menos 2 participantes acima para alternar a vez entre eles.</div>`
    : "";

  panel.innerHTML = `
    <div class="draft-head">
      <span class="draft-kicker">🎙️ Jogo ${matchIdx + 1} de ${openMatches.length} • Vez de ${esc(turnUser.name)}</span>
      <button class="btn btn-surface btn-icon" id="btn-draft-close">✕ Sair</button>
    </div>
    ${singleUserWarn}
    <div class="draft-queue" id="draft-queue">${queueHtml}</div>
    <div class="draft-match-box">
      <div class="side home"><span>${esc(h.name)}</span>${renderTeamLogo(h, "lg")}</div>
      <div class="score-box">
        <input type="number" min="0" max="20" placeholder="-" id="draft-home" aria-label="Palpite ${esc(h.name)}" value="${esc(turnPick.home ?? "")}">
        <span class="vs">×</span>
        <input type="number" min="0" max="20" placeholder="-" id="draft-away" aria-label="Palpite ${esc(a.name)}" value="${esc(turnPick.away ?? "")}">
      </div>
      <div class="side away">${renderTeamLogo(a, "lg")}<span>${esc(a.name)}</span></div>
    </div>
    <div class="draft-alert" id="draft-dup-alert"></div>
    <div class="draft-actions">
      <button class="btn btn-surface" id="btn-draft-back" ${matchIdx === 0 && stepIdx === 0 ? "disabled" : ""}>← Voltar</button>
      <button class="btn btn-primary" id="btn-draft-confirm">✓ Confirmar (Enter) →</button>
    </div>
  `;

  updateDraftDuplicateUIView({ users, competitionId, ctx, homeVal: turnPick.home ?? "", awayVal: turnPick.away ?? "" });
}
