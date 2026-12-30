import { esc, formatDatePt, isDarkHexColor, resolveBroadcastClubColor } from "../domain/utils.js";
import { isMatchLocked, getMatchScore } from "../domain/league.js";
import { evaluatePick } from "../domain/scoring.js";
import { renderTeamLogo } from "./team-logo.js";

function formatCountdown(targetMs, nowMs = Date.now()) {
  const diff = targetMs - nowMs;
  if (diff <= 0) return { text: "Rodada em andamento", urgent: false };
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);
  if (days >= 1) return { text: `⏳ Próximo jogo em ${days}d ${hours % 24}h`, urgent: false };
  if (hours >= 2) return { text: `⏳ Fecha em ${hours}h ${mins % 60}m`, urgent: false };
  if (hours >= 1) return { text: `🔥 Fecha em ${hours}h ${mins % 60}m`, urgent: true };
  return { text: `🔥 Fecha em ${Math.max(1, mins)} min`, urgent: true };
}

const CLUB_PAGE_SIZE = 10;

export function renderMatchesView({
  competition,
  matches,
  teamsById,
  posById,
  picks,
  clubFilter,
  clubPage = 1,
  matchFilter = "all",
  openDraftMatchId,
}) {
  const scoringRules = competition.rules?.scoring;
  const multByStage = competition.rules?.scoringMultiplierByStage || {};
  const list = document.getElementById("matches-list");

  // Barra de progresso sobre os jogos visíveis da rodada/agenda (antes do filtro de status).
  const totalCount = matches.length;
  const filledCount = matches.filter((m) => {
    const p = picks[m.id];
    const hasPick = p && p.home !== "" && p.away !== "";
    return hasPick || m.status === "FINISHED";
  }).length;
  const pct = totalCount > 0 ? Math.round((filledCount / totalCount) * 100) : 0;

  const progressFill = document.getElementById("round-progress-fill");
  const progressLabel = document.getElementById("round-progress-label");
  if (progressFill?.style) progressFill.style.width = `${pct}%`;
  if (progressLabel) {
    progressLabel.textContent = `${filledCount}/${totalCount} (${pct}%)`;
    progressLabel.classList.toggle("complete", totalCount > 0 && filledCount === totalCount);
  }

  // Contagem regressiva / data de fechamento do próximo jogo aberto.
  const deadlineEl = document.getElementById("round-deadline");
  if (deadlineEl) {
    const nowMs = Date.now();
    const nextDated = matches
      .filter((m) => !isMatchLocked(m) && m.date)
      .map((m) => ({ m, ts: Date.parse(m.date) }))
      .filter((x) => !Number.isNaN(x.ts) && x.ts > nowMs)
      .sort((a, b) => a.ts - b.ts)[0];

    if (nextDated) {
      const cd = formatCountdown(nextDated.ts, nowMs);
      deadlineEl.textContent = cd.text;
      deadlineEl.classList.toggle("urgent", cd.urgent);
      deadlineEl.hidden = false;
    } else {
      const fallbackLabel = matches.find((m) => !isMatchLocked(m) && m.dateLabel)?.dateLabel || "";
      if (fallbackLabel) {
        deadlineEl.textContent = `📅 ${fallbackLabel}`;
        deadlineEl.classList.remove("urgent");
        deadlineEl.hidden = false;
      } else {
        deadlineEl.hidden = true;
      }
    }
  }

  const filterEl = document.getElementById("match-filters");
  if (filterEl?.querySelectorAll) {
    filterEl.querySelectorAll(".filter-pill").forEach((pill) => {
      pill.classList.toggle("active", pill.dataset.matchFilter === matchFilter);
    });
  }

  const filteredMatches = matches.filter((m) => {
    if (matchFilter === "pending") {
      if (isMatchLocked(m)) return false;
      const p = picks[m.id];
      return !p || p.home === "" || p.away === "";
    }
    if (matchFilter === "live") return m.status === "LIVE";
    if (matchFilter === "finished") return m.status === "FINISHED";
    return true;
  });

  const paginationEl = document.getElementById("club-pagination");
  if (!filteredMatches.length) {
    if (paginationEl) {
      paginationEl.hidden = true;
      paginationEl.innerHTML = "";
    }
    const emptyMsg = matchFilter === "pending"
      ? { icon: "🎉", title: "Tudo palpitado!", sub: "Você já preencheu todos os jogos em aberto deste filtro." }
      : matchFilter === "live"
      ? { icon: "🏟️", title: "Nenhum jogo ao vivo agora", sub: "Quando a bola rolar, os confrontos em andamento aparecem aqui." }
      : matchFilter === "finished"
      ? { icon: "⏳", title: "Nenhum jogo encerrado", sub: "Os resultados oficiais e a pontuação dos palpites aparecerão aqui." }
      : { icon: "📭", title: "Nenhuma partida encontrada", sub: "Troque a rodada ou limpe os filtros para ver os confrontos." };
    list.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">${emptyMsg.icon}</div>
        <div class="empty-title">${emptyMsg.title}</div>
        <div class="empty-sub">${emptyMsg.sub}</div>
      </div>
    `;
    return;
  }

  const sortedMatches = clubFilter
    ? filteredMatches
    : [...filteredMatches].sort((a, b) => {
        const ta = a.date ? Date.parse(a.date) : NaN;
        const tb = b.date ? Date.parse(b.date) : NaN;
        if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
        if (!Number.isNaN(ta)) return -1;
        if (!Number.isNaN(tb)) return 1;
        return 0;
      });
  let pageMatches = sortedMatches;
  if (clubFilter && sortedMatches.length > CLUB_PAGE_SIZE) {
    const totalPages = Math.ceil(sortedMatches.length / CLUB_PAGE_SIZE);
    const curPage = Math.max(1, Math.min(totalPages, Number(clubPage) || 1));
    const start = (curPage - 1) * CLUB_PAGE_SIZE;
    const end = Math.min(start + CLUB_PAGE_SIZE, sortedMatches.length);
    pageMatches = sortedMatches.slice(start, end);

    if (paginationEl) {
      const pageBtns = Array.from({ length: totalPages }, (_, i) => {
        const p = i + 1;
        return `<button type="button" class="filter-pill ${p === curPage ? "active" : ""}" data-club-page="${p}" aria-current="${p === curPage ? "page" : "false"}">${p}</button>`;
      }).join("");
      paginationEl.innerHTML = `
        <button type="button" class="btn btn-surface btn-icon" data-club-page="${curPage - 1}" ${curPage <= 1 ? "disabled" : ""} aria-label="Página anterior">◀</button>
        <div class="club-page-pills">${pageBtns}</div>
        <button type="button" class="btn btn-surface btn-icon" data-club-page="${curPage + 1}" ${curPage >= totalPages ? "disabled" : ""} aria-label="Próxima página">▶</button>
        <span class="club-page-meta">${start + 1}–${end} de ${sortedMatches.length} jogos</span>
      `;
      paginationEl.hidden = false;
    }
  } else if (paginationEl) {
    paginationEl.hidden = true;
    paginationEl.innerHTML = "";
  }

  list.innerHTML = pageMatches.map((m) => {
    const h = teamsById[m.home] || (m.placeholder?.home ? { id: "TBD", name: m.placeholder.home } : null);
    const a = teamsById[m.away] || (m.placeholder?.away ? { id: "TBD", name: m.placeholder.away } : null);
    if (!h || !a) return "";
    const locked = isMatchLocked(m) || !m.home || !m.away;
    const s = getMatchScore(m, picks);
    const userPick = picks[m.id];
    const hasCompletePick = s.home !== "" && s.away !== "";
    const active = hasCompletePick ? "active" : "";
    const draftFocus = openDraftMatchId && openDraftMatchId === m.id ? "draft-focus" : "";

    let stateClass = "";
    let statusBadge = "";
    const legLabel = m.leg ? ` • Jogo ${m.leg}` : "";
    const dateTxt = formatDatePt(m.date) || m.dateLabel || "";
    let leftMeta = `${clubFilter && m.round ? `${m.round}ª Rod. • ` : ""}${dateTxt ? `${dateTxt} • ` : ""}${m.venue || `${h.id} × ${a.id}`}${legLabel}`;

    const pen = m.score?.penalties;
    const penTxt = pen && pen.home != null && pen.away != null ? ` (Pên. ${pen.home}×${pen.away})` : "";

    if (m.status === "FINISHED") {
      const mult = multByStage[m.stageId] ?? 1;
      const ev = evaluatePick(userPick, m, scoringRules, mult);
      const pickTxt = userPick && userPick.home !== "" && userPick.away !== ""
        ? `Palpite: ${userPick.home}×${userPick.away}`
        : "Sem palpite";
      leftMeta = `${leftMeta}${penTxt} • ${pickTxt}`;
      if (ev) {
        stateClass = `result-${ev.type}`;
        const icon = ev.type === "cravada" ? "🎯" : ev.type === "vencedor" ? "✅" : "❌";
        statusBadge = `<span class="status-pill status-${ev.type}">${icon} ${ev.label} (+${ev.points})</span>`;
      } else {
        statusBadge = `<span class="status-pill status-finished">Encerrado</span>`;
      }
    } else if (m.status === "LIVE") {
      stateClass = "is-live";
      const pickTxt = userPick && userPick.home !== "" && userPick.away !== ""
        ? ` • Palpite: ${userPick.home}×${userPick.away}`
        : "";
      leftMeta = `${leftMeta}${penTxt}${pickTxt}`;
      statusBadge = `<span class="status-pill status-live"><span class="live-dot"></span>Ao Vivo</span>`;
    } else if (m.status === "POSTPONED") {
      statusBadge = `<span class="status-pill">Adiado</span>`;
    } else if (locked) {
      statusBadge = `<span class="status-pill status-live">Travado</span>`;
    } else if (s.isSimulated && hasCompletePick) {
      statusBadge = `<span class="status-pill status-sim">✓ Palpite salvo</span>`;
    } else if (s.home !== "" || s.away !== "") {
      statusBadge = `<span class="status-pill">Falta 1 placar</span>`;
    }

    const posH = posById[h.id] ? `<span class="pos-pill">${posById[h.id]}º</span>` : "";
    const posA = posById[a.id] ? `<span class="pos-pill">${posById[a.id]}º</span>` : "";

    const stepAttrs = (side) => `type="button" class="score-step" data-id="${esc(m.id)}" data-side="${side}" ${locked ? "disabled" : ""}`;
    const homeColor = resolveBroadcastClubColor(h.color, false, "#bbce00");
    const awayColor = resolveBroadcastClubColor(a.color, false, "#38bdf8");
    const clubTone = `${isDarkHexColor(homeColor) ? " home-dark" : ""}${isDarkHexColor(awayColor) ? " away-dark" : ""}`;

    return `
      <div class="match-row ${active} ${stateClass} ${draftFocus}${clubTone}" data-id="${esc(m.id)}" style="--home-color:${homeColor};--away-color:${awayColor}">
        <div class="match-grid">
          <div class="side home">
            <span class="team-name-wrap"><span>${esc(h.name)}</span>${posH}</span>
            ${renderTeamLogo(h, "md")}
          </div>
          <div class="score-box">
            <div class="score-stepper">
              <button ${stepAttrs("home")} data-delta="-1" aria-label="Diminuir gols ${esc(h.name)}">−</button>
              <input type="number" min="0" max="20" placeholder="-" aria-label="Gols ${esc(h.name)}" data-id="${esc(m.id)}" data-side="home" value="${esc(s.home)}" ${locked ? "disabled" : ""}>
              <button ${stepAttrs("home")} data-delta="1" aria-label="Aumentar gols ${esc(h.name)}">+</button>
            </div>
            <span class="vs">×</span>
            <div class="score-stepper">
              <button ${stepAttrs("away")} data-delta="-1" aria-label="Diminuir gols ${esc(a.name)}">−</button>
              <input type="number" min="0" max="20" placeholder="-" aria-label="Gols ${esc(a.name)}" data-id="${esc(m.id)}" data-side="away" value="${esc(s.away)}" ${locked ? "disabled" : ""}>
              <button ${stepAttrs("away")} data-delta="1" aria-label="Aumentar gols ${esc(a.name)}">+</button>
            </div>
          </div>
          <div class="side away">
            ${renderTeamLogo(a, "md")}
            <span class="team-name-wrap">${posA}<span>${esc(a.name)}</span></span>
          </div>
        </div>
        <div class="match-meta">
          <span>${esc(leftMeta)}</span>
          <span class="match-status-slot">${statusBadge}</span>
        </div>
      </div>
    `;
  }).join("");
}
