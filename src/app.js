import { DEFAULT_SCORING, esc } from "./domain/utils.js";
import {
  isMatchLocked,
  getActiveZones,
  resolveCompetitionTeams,
  computeStandings,
} from "./domain/league.js";
import {
  computeTeamRatings,
  simulateMatchScore,
  runMonteCarlo,
} from "./domain/simulation.js";
import {
  getUserPicksForCompetition,
  computeUserScoreboard,
  computeGlobalScoreboard,
  computeRankingDeltas,
  computeRoundHighlights,
  computeUserFormAndBadges,
  computeEvolutionSeries,
  computeHeadToHead,
  formatWhatsappSummary,
  getRotatedTurnOrder,
} from "./domain/scoring.js";
import {
  DEFAULT_COMPETITION_ID,
  loadStore,
  saveStore,
  normalizeFullStore,
  parseCompactStore,
  decodeStoreFromHash,
  encodeStoreToHashAsync,
  decodeStoreFromHashAsync,
  mergeStores,
} from "./domain/storage.js";
import { renderTeamLogo } from "./components/team-logo.js";
import { renderStandingsView } from "./components/standings-view.js";
import { renderMatchesView } from "./components/matches-view.js";
import { renderDraftPanelView, updateDraftDuplicateUIView } from "./components/draft-panel.js";
import { renderRankingView } from "./components/ranking-view.js";
import { renderEvolutionChartView } from "./components/evolution-chart.js";
import { renderHeadToHeadView } from "./components/head-to-head-view.js";

function showToast(message, variant = "ok") {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast${variant === "warn" ? " warn" : ""}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

const cssEscape = (id) => (typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(id) : id);

async function copyTextWithFeedback(text, toastMsg, promptLabel, onCopied) {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      showToast(toastMsg);
      if (onCopied) onCopied();
      return;
    }
  } catch {
    // Fallback para prompt
  }
  if (typeof window !== "undefined" && window.prompt) {
    window.prompt(promptLabel, text);
  }
}

let saveFlashTimer = null;
function showSaveFeedback(ok) {
  const el = document.getElementById("save-indicator");
  if (!el) return;
  if (!ok) {
    el.textContent = "⚠️ Armazenamento local bloqueado";
    el.classList.add("warn");
    return;
  }
  const hora = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  el.classList.remove("warn");
  el.textContent = `✓ Palpite salvo (${hora})`;
  el.classList.add("flash");
  clearTimeout(saveFlashTimer);
  saveFlashTimer = setTimeout(() => el.classList.remove("flash"), 700);
}

function persistStore(store, opts = {}) {
  return saveStore(store, { ...opts, onFeedback: showSaveFeedback });
}

const defaultCompId = FALLBACK_COMPETITIONS[0]?.id || DEFAULT_COMPETITION_ID;
let initialStore = loadStore(globalThis.localStorage, defaultCompId);
let restoredFromLink = false;
if (typeof location !== "undefined" && location.hash && !location.hash.includes("bolaoz=")) {
  const imported = decodeStoreFromHash(location.hash);
  if (imported) {
    initialStore = mergeStores(initialStore, imported);
    persistStore(initialStore);
    restoredFromLink = true;
    if (typeof history !== "undefined" && history.replaceState) {
      history.replaceState(null, "", `${location.pathname}${location.search}`);
    }
  }
}

const competitionsById = Object.fromEntries(FALLBACK_COMPETITIONS.map((c) => [c.id, c]));
const activeCompId = competitionsById[initialStore.activeCompetitionId]
  ? initialStore.activeCompetitionId
  : defaultCompId;
const initialComp = competitionsById[activeCompId];

const state = {
  teamsById: Object.fromEntries(FALLBACK_TEAMS.map((t) => [t.id, t])),
  competitions: [...FALLBACK_COMPETITIONS],
  activeCompetitionId: activeCompId,
  activeRound: initialComp?.currentRound || 1,
  standingsView: "all",
  zonePreset: initialComp?.rules?.defaultZonePreset || null,
  rankingScope: "all",
  rankingTab: "table",
  matchFilter: "all",
  h2hUserAId: null,
  h2hUserBId: null,
  h2hPrivacy: false,
  clubFilter: null,
  showProbs: false,
  probs: null,
  userChangedRound: false,
  store: initialStore,
  restoredFromLink,
  draft: { enabled: false, matchIdx: 0, stepIdx: 0, completed: false },
};

function getActiveCompetition() {
  return state.competitions.find((c) => c.id === state.activeCompetitionId) || state.competitions[0];
}

function getActiveUser(store = state.store) {
  return store.users.find((u) => u.id === store.activeUserId) || store.users[0];
}

function getUserPicks(user, compId = state.activeCompetitionId) {
  return getUserPicksForCompetition(user, compId);
}

function getOpenRoundMatches() {
  const comp = getActiveCompetition();
  return comp.matches.filter((m) => m.round === state.activeRound && !isMatchLocked(m) && m.home && m.away);
}

function getCurrentDraftContext() {
  const openMatches = getOpenRoundMatches();
  if (!openMatches.length) return { openMatches, match: null, queue: [], turnUser: null };
  const matchIdx = Math.min(state.draft.matchIdx, openMatches.length - 1);
  const match = openMatches[matchIdx];
  const queue = getRotatedTurnOrder(state.store.users, matchIdx);
  const stepIdx = Math.min(state.draft.stepIdx, Math.max(0, queue.length - 1));
  state.draft.matchIdx = matchIdx;
  state.draft.stepIdx = stepIdx;
  return { openMatches, match, queue, turnUser: queue[stepIdx] || null };
}

function syncDraftActiveUser() {
  if (!state.draft.enabled || state.draft.completed) return;
  const { turnUser } = getCurrentDraftContext();
  if (turnUser && state.store.activeUserId !== turnUser.id) {
    state.store.activeUserId = turnUser.id;
    persistStore(state.store, { silent: true });
  }
}

function getRounds() {
  const comp = getActiveCompetition();
  const rounds = [...new Set(comp.matches.map((m) => m.round).filter((r) => r != null))].sort((a, b) => a - b);
  return rounds.length ? rounds : [comp.currentRound || 1];
}

let officialCache = { compRef: null, teamsRef: null, byView: {} };
function getOfficialStandings(view = "all") {
  const comp = getActiveCompetition();
  if (officialCache.compRef !== comp || officialCache.teamsRef !== state.teamsById) {
    officialCache = { compRef: comp, teamsRef: state.teamsById, byView: {} };
  }
  if (!officialCache.byView[view]) {
    officialCache.byView[view] = computeStandings(comp, {}, view, { teamsById: state.teamsById });
  }
  return officialCache.byView[view];
}

function renderCompetitionSelect() {
  const sel = document.getElementById("competition-select");
  if (!sel) return;
  sel.innerHTML = state.competitions
    .map((c) => `<option value="${esc(c.id)}" ${c.id === state.activeCompetitionId ? "selected" : ""}>${esc(c.name)} ${esc(c.season)}</option>`)
    .join("");
}

function renderHeaderMeta() {
  const comp = getActiveCompetition();
  const totalRounds = getRounds().length;
  document.getElementById("page-title").textContent = `Simulador ${comp.name} ${comp.season}`;
  document.getElementById("page-subtitle").textContent =
    `Temporada ${comp.season} • ${state.activeRound}ª de ${totalRounds} rodadas • Palpites salvos localmente por participante`;

  const sc = comp.rules?.scoring || DEFAULT_SCORING;
  const criteria = comp.rules?.criteriaLabel || "Pontos → Vitórias → Saldo → Gols Pró → Confronto Direto";
  document.getElementById("criteria-info").innerHTML =
    `<strong>Critérios:</strong> ${esc(criteria)} • ` +
    `<strong>Bolão:</strong> 🎯 Cravada (${sc.cravada} pts) • ✅ Vencedor/Empate (${sc.vencedor} pt) • ❌ Isolada (${sc.isolada} pts)`;

  const dt = comp.updatedAt ? new Date(comp.updatedAt).toLocaleString("pt-BR") : "—";
  const sourceText = comp.source === "base-local-embutida"
    ? "Modo offline (base local)"
    : `Fonte: ${comp.source} • Atualizado em ${dt}`;
  document.getElementById("sync-info").textContent = ` • ${sourceText}`;
}

function renderUserBarAndRanking() {
  const comp = getActiveCompetition();
  const user = getActiveUser();
  const users = state.store.users;
  const rows = state.rankingScope === "global"
    ? computeGlobalScoreboard(users, state.competitions)
    : computeUserScoreboard(users, comp, state.rankingScope === "round" ? state.activeRound : null);
  const deltas = state.rankingScope === "all" ? computeRankingDeltas(users, comp) : {};
  const highlights = computeRoundHighlights(users, comp, state.rankingScope === "round" ? state.activeRound : null);
  const formAndBadges = computeUserFormAndBadges(users, comp, {
    activeRound: state.activeRound,
    teamsById: state.teamsById,
  });

  renderRankingView({
    users,
    activeUser: user,
    rows,
    scope: state.rankingScope,
    activeRound: state.activeRound,
    scoringRules: comp.rules?.scoring,
    deltas,
    highlights,
    formAndBadges,
  });

  const tabsEl = document.getElementById("ranking-tabs");
  if (tabsEl?.querySelectorAll) {
    tabsEl.querySelectorAll(".filter-pill").forEach((pill) => {
      pill.classList.toggle("active", pill.dataset.tab === state.rankingTab);
    });
  }
  const rankFilters = document.getElementById("ranking-filters");
  const rankMeta = document.getElementById("ranking-meta");
  if (rankFilters) rankFilters.hidden = state.rankingTab !== "table";
  if (rankMeta) rankMeta.hidden = state.rankingTab !== "table";
  const tablePanel = document.getElementById("ranking-table-panel");
  const evoPanel = document.getElementById("evolution-panel");
  const h2hPanel = document.getElementById("h2h-panel");
  if (tablePanel) tablePanel.hidden = state.rankingTab !== "table";
  if (evoPanel) evoPanel.hidden = state.rankingTab !== "evolution";
  if (h2hPanel) h2hPanel.hidden = state.rankingTab !== "h2h";

  if (state.rankingTab === "evolution") {
    renderEvolutionChartView({ evolution: computeEvolutionSeries(users, comp) });
  } else if (state.rankingTab === "h2h") {
    const userA = users.find((u) => u.id === state.h2hUserAId) || user;
    const userB = users.find((u) => u.id === state.h2hUserBId && u.id !== userA?.id)
      || users.find((u) => u.id !== userA?.id)
      || userA;
    if (userA) state.h2hUserAId = userA.id;
    if (userB) state.h2hUserBId = userB.id;
    renderHeadToHeadView({
      users,
      userA,
      userB,
      activeRound: state.activeRound,
      teamsById: state.teamsById,
      data: computeHeadToHead(userA, userB, comp, state.activeRound),
      privacy: state.h2hPrivacy,
    });
  }
}

function renderStandings() {
  const comp = getActiveCompetition();
  const view = state.standingsView || "all";
  const official = getOfficialStandings(view);
  const officialPosById = Object.fromEntries(official.table.map((t, i) => [t.id, i + 1]));

  const picks = getUserPicks(getActiveUser());
  const { table, simulatedRoundMatches } = computeStandings(comp, picks, view, { teamsById: state.teamsById });
  const roundMatches = comp.matches.filter((m) => m.round === state.activeRound);
  const simCount = roundMatches.filter((m) => {
    const off = m.score?.regular;
    const locked = isMatchLocked(m) && off?.home != null && off?.away != null;
    if (locked) return true;
    const p = picks[m.id];
    return p && p.home !== "" && p.away !== "";
  }).length;

  renderStandingsView({
    competition: comp,
    table,
    officialPosById,
    view,
    zonePreset: state.zonePreset,
    clubFilter: state.clubFilter,
    showProbs: state.showProbs,
    probs: state.probs,
    simCount,
    roundMatchesCount: roundMatches.length,
    activeRound: state.activeRound,
    simulatedRoundMatches,
  });
}

function renderRoundControls() {
  const comp = getActiveCompetition();
  const rounds = getRounds();
  const totalRounds = rounds[rounds.length - 1];
  const select = document.getElementById("round-select");
  const clearBtn = document.getElementById("btn-clear-club");
  select.innerHTML = rounds.map((r) => `<option value="${r}" ${r === state.activeRound ? "selected" : ""}>${r}ª Rodada</option>`).join("");

  if (state.clubFilter) {
    const club = state.teamsById[state.clubFilter];
    document.getElementById("round-title").innerHTML = club
      ? `<span class="round-title-wrap">${renderTeamLogo(club, "sm")}<span>Agenda: ${esc(club.name)}</span></span>`
      : `Agenda: ${esc(state.clubFilter)}`;
    if (clearBtn?.style) clearBtn.style.display = "inline-flex";
    document.getElementById("btn-prev-round").disabled = true;
    document.getElementById("btn-next-round").disabled = true;
    select.disabled = true;
  } else {
    document.getElementById("round-title").textContent = `${state.activeRound}ª Rodada${state.activeRound === totalRounds ? " (Última)" : ""}`;
    if (clearBtn?.style) clearBtn.style.display = "none";
    document.getElementById("btn-prev-round").disabled = rounds.indexOf(state.activeRound) <= 0;
    document.getElementById("btn-next-round").disabled = rounds.indexOf(state.activeRound) >= rounds.length - 1;
    select.disabled = false;
  }
}

function renderMatches() {
  const comp = getActiveCompetition();
  const official = getOfficialStandings("all");
  const posById = Object.fromEntries(official.table.map((t, i) => [t.id, i + 1]));
  const matches = state.clubFilter
    ? comp.matches.filter((m) => m.home === state.clubFilter || m.away === state.clubFilter)
    : comp.matches.filter((m) => m.round === state.activeRound);
  const picks = getUserPicks(getActiveUser());
  const openDraftMatch = state.draft.enabled && !state.draft.completed
    ? getCurrentDraftContext().match
    : null;

  renderMatchesView({
    competition: comp,
    matches,
    teamsById: state.teamsById,
    posById,
    picks,
    clubFilter: state.clubFilter,
    matchFilter: state.matchFilter,
    openDraftMatchId: openDraftMatch?.id || null,
  });
}

function renderDraftPanel() {
  renderDraftPanelView({
    enabled: state.draft.enabled,
    completed: state.draft.completed,
    matchIdx: state.draft.matchIdx,
    stepIdx: state.draft.stepIdx,
    activeRound: state.activeRound,
    users: state.store.users,
    competitionId: state.activeCompetitionId,
    teamsById: state.teamsById,
    ctx: getCurrentDraftContext(),
  });
}

function renderAll() {
  syncDraftActiveUser();
  renderCompetitionSelect();
  renderHeaderMeta();
  renderRoundControls();
  renderUserBarAndRanking();
  renderDraftPanel();
  renderMatches();
  renderStandings();
}

function clampDraftInput(input) {
  const raw = input.value.trim();
  if (raw === "") return "";
  const val = Math.max(0, Math.min(20, Math.floor(Number(raw))));
  const normalized = Number.isNaN(val) ? "" : String(val);
  input.value = normalized;
  return normalized;
}

function resetDraft() {
  state.draft.matchIdx = 0;
  state.draft.stepIdx = 0;
  state.draft.completed = false;
}

function setActiveRound(round) {
  state.activeRound = round;
  state.userChangedRound = true;
  resetDraft();
  renderAll();
}

function setActiveCompetition(compId) {
  const comp = state.competitions.find((c) => c.id === compId);
  if (!comp) return;
  state.activeCompetitionId = comp.id;
  state.store.activeCompetitionId = comp.id;
  state.activeRound = comp.currentRound || getRounds()[0];
  state.standingsView = "all";
  state.zonePreset = comp.rules?.defaultZonePreset || null;
  state.clubFilter = null;
  state.probs = null;
  state.userChangedRound = false;
  resetDraft();
  persistStore(state.store, { silent: true });
  renderAll();
}

function fillActiveRound(fn) {
  const comp = getActiveCompetition();
  const picks = getUserPicks(getActiveUser());
  comp.matches
    .filter((m) => m.round === state.activeRound && !isMatchLocked(m) && m.home && m.away)
    .forEach((m) => {
      const [h, a] = fn(m);
      if (h === "" && a === "") delete picks[m.id];
      else picks[m.id] = { home: h, away: a };
    });
  state.probs = null;
  persistStore(state.store);
  renderUserBarAndRanking();
  renderDraftPanel();
  renderMatches();
  renderStandings();
  showToast(`✓ Rodada ${state.activeRound} atualizada`);
}

function refreshMonteCarlo() {
  const btn = document.getElementById("btn-monte-carlo");
  if (btn) btn.textContent = "⏳ Calculando...";
  setTimeout(() => {
    const comp = getActiveCompetition();
    const picks = getUserPicks(getActiveUser());
    const zones = getActiveZones(comp, state.zonePreset);
    state.probs = runMonteCarlo(comp, picks, 1000, zones, Math.random, { teamsById: state.teamsById });
    if (btn) btn.textContent = "📊 Probabilidades";
    renderStandings();
  }, 0);
}

function addUser() {
  const input = document.getElementById("new-user-name");
  const name = (input.value || "").trim();
  if (!name) return;
  const existing = state.store.users.find((u) => u.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    state.store.activeUserId = existing.id;
  } else {
    const id = `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    state.store.users.push({ id, name, picksByCompetition: {} });
    state.store.activeUserId = id;
  }
  input.value = "";
  persistStore(state.store);
  renderAll();
}

function selectUser(userId) {
  state.store.activeUserId = userId;
  if (state.draft.enabled && !state.draft.completed) {
    const { queue } = getCurrentDraftContext();
    const pos = queue.findIndex((u) => u.id === userId);
    if (pos !== -1) state.draft.stepIdx = pos;
  }
  persistStore(state.store);
  renderAll();
}

function confirmDraftTurn() {
  const { openMatches, match, queue, turnUser } = getCurrentDraftContext();
  if (!match || !turnUser) return;

  const homeEl = document.getElementById("draft-home");
  const awayEl = document.getElementById("draft-away");
  const h = clampDraftInput(homeEl);
  const a = clampDraftInput(awayEl);

  if (h === "" || a === "") {
    const alertEl = document.getElementById("draft-dup-alert");
    if (alertEl) {
      alertEl.textContent = "Preencha os dois placares antes de confirmar.";
      alertEl.classList.remove("ok");
      alertEl.classList.add("open");
    }
    if (h === "") homeEl.focus();
    else awayEl.focus();
    return;
  }

  const picks = getUserPicks(turnUser);
  picks[match.id] = { home: h, away: a };
  state.probs = null;
  persistStore(state.store);

  if (state.draft.stepIdx + 1 < queue.length) {
    state.draft.stepIdx += 1;
  } else if (state.draft.matchIdx + 1 < openMatches.length) {
    state.draft.matchIdx += 1;
    state.draft.stepIdx = 0;
  } else {
    state.draft.completed = true;
  }

  renderAll();
  const nextHome = document.getElementById("draft-home");
  if (nextHome) {
    nextHome.focus();
    nextHome.select();
  }
}

function stepDraftBack() {
  const openMatches = getOpenRoundMatches();
  if (!openMatches.length || !state.store.users.length) return;
  if (state.draft.completed) {
    state.draft.completed = false;
    state.draft.matchIdx = openMatches.length - 1;
    state.draft.stepIdx = state.store.users.length - 1;
  } else if (state.draft.stepIdx > 0) {
    state.draft.stepIdx -= 1;
  } else if (state.draft.matchIdx > 0) {
    state.draft.matchIdx -= 1;
    state.draft.stepIdx = state.store.users.length - 1;
  }
  renderAll();
  const homeEl = document.getElementById("draft-home");
  if (homeEl) homeEl.focus();
}

// Event Listeners
document.getElementById("competition-select").addEventListener("change", (e) => {
  setActiveCompetition(e.target.value);
});

function applyMatchPickUpdate(matchId, side, rawVal) {
  const comp = getActiveCompetition();
  const match = comp.matches.find((m) => m.id === matchId);
  if (!match || isMatchLocked(match)) return;

  const picks = getUserPicks(getActiveUser());
  const current = picks[matchId] || { home: "", away: "" };
  const next = { home: current.home ?? "", away: current.away ?? "" };
  next[side] = rawVal;

  if (next.home === "" && next.away === "") delete picks[matchId];
  else picks[matchId] = next;

  const savedOk = persistStore(state.store);
  state.probs = null;
  const escapedMatchId = cssEscape(matchId);
  const card = document.querySelector(`.match-row[data-id="${escapedMatchId}"]`);
  if (card) {
    const complete = next.home !== "" && next.away !== "";
    card.classList.toggle("active", complete);
    if (complete && savedOk) {
      card.classList.remove("just-saved");
      void card.offsetWidth;
      card.classList.add("just-saved");
    }
    const slot = card.querySelector(".match-status-slot");
    if (slot) {
      if (complete) {
        slot.innerHTML = `<span class="status-pill status-sim">✓ Palpite atualizado</span>`;
      } else if (next.home !== "" || next.away !== "") {
        slot.innerHTML = `<span class="status-pill">Falta 1 placar</span>`;
      } else {
        slot.innerHTML = "";
      }
    }
  }
  const roundMatches = state.clubFilter
    ? comp.matches.filter((m) => m.home === state.clubFilter || m.away === state.clubFilter)
    : comp.matches.filter((m) => m.round === state.activeRound);
  const filled = roundMatches.filter((m) => {
    const p = picks[m.id];
    return (p && p.home !== "" && p.away !== "") || m.status === "FINISHED";
  }).length;
  const pct = roundMatches.length ? Math.round((filled / roundMatches.length) * 100) : 0;
  const fillEl = document.getElementById("round-progress-fill");
  const labelEl = document.getElementById("round-progress-label");
  if (fillEl?.style) fillEl.style.width = `${pct}%`;
  if (labelEl) {
    labelEl.textContent = `${filled}/${roundMatches.length} (${pct}%)`;
    labelEl.classList.toggle("complete", roundMatches.length > 0 && filled === roundMatches.length);
  }
  renderUserBarAndRanking();
  renderDraftPanel();
  renderStandings();
}

document.getElementById("matches-list").addEventListener("input", (e) => {
  const input = e.target;
  if (input.tagName !== "INPUT") return;
  applyMatchPickUpdate(input.dataset.id, input.dataset.side, clampDraftInput(input));
});

document.getElementById("matches-list").addEventListener("click", (e) => {
  const btn = e.target.closest?.(".score-step");
  if (!btn || btn.disabled) return;
  const matchId = btn.dataset.id;
  const side = btn.dataset.side;
  const delta = Number(btn.dataset.delta);
  const escapedMatchId = cssEscape(matchId);
  const input = document.querySelector(`#matches-list input[data-id="${escapedMatchId}"][data-side="${side}"]`);
  if (!input) return;
  const cur = input.value.trim() === "" ? (delta > 0 ? -1 : 0) : Number(input.value);
  const nextVal = String(Math.max(0, Math.min(20, cur + delta)));
  input.value = nextVal;
  applyMatchPickUpdate(matchId, side, nextVal);
});

document.getElementById("btn-random").addEventListener("click", () => {
  const comp = getActiveCompetition();
  const model = computeTeamRatings(comp, getUserPicks(getActiveUser()), { teamsById: state.teamsById });
  fillActiveRound((m) => simulateMatchScore(m.home, m.away, model).map(String));
});
document.getElementById("btn-home").addEventListener("click", () => fillActiveRound(() => ["2", "0"]));
document.getElementById("btn-draw").addEventListener("click", () => fillActiveRound(() => ["1", "1"]));
document.getElementById("btn-reset").addEventListener("click", () => fillActiveRound(() => ["", ""]));

document.getElementById("btn-sim-season").addEventListener("click", () => {
  const comp = getActiveCompetition();
  const picks = getUserPicks(getActiveUser());
  const model = computeTeamRatings(comp, picks, { teamsById: state.teamsById });
  comp.matches.forEach((m) => {
    if (isMatchLocked(m) || !m.home || !m.away) return;
    const p = picks[m.id];
    if (p && p.home !== "" && p.away !== "") return;
    const [hg, ag] = simulateMatchScore(m.home, m.away, model);
    picks[m.id] = { home: String(hg), away: String(ag) };
  });
  state.probs = null;
  persistStore(state.store);
  renderAll();
  showToast("🏆 Temporada simulada nos jogos em aberto!");
});

document.getElementById("btn-monte-carlo").addEventListener("click", () => {
  state.showProbs = !state.showProbs;
  const btn = document.getElementById("btn-monte-carlo");
  if (btn) btn.classList.toggle("btn-primary", state.showProbs);
  if (state.showProbs) refreshMonteCarlo();
  else renderStandings();
});

document.getElementById("btn-add-user").addEventListener("click", addUser);
document.getElementById("new-user-name").addEventListener("keydown", (e) => {
  if (e.key === "Enter") addUser();
});
document.getElementById("user-select").addEventListener("change", (e) => selectUser(e.target.value));
document.getElementById("btn-del-user").addEventListener("click", () => {
  if (state.store.users.length <= 1) return;
  const idx = state.store.users.findIndex((u) => u.id === state.store.activeUserId);
  if (idx === -1) return;
  state.store.users.splice(idx, 1);
  state.store.activeUserId = state.store.users[0].id;
  state.draft.stepIdx = Math.min(state.draft.stepIdx, state.store.users.length - 1);
  persistStore(state.store);
  renderAll();
  showToast("Participante removido.");
});
document.getElementById("ranking-body").addEventListener("click", (e) => {
  const row = e.target.closest("tr[data-user-id]");
  if (!row) return;
  selectUser(row.dataset.userId);
});

document.getElementById("round-select").addEventListener("change", (e) => setActiveRound(Number(e.target.value)));
document.getElementById("btn-prev-round").addEventListener("click", () => {
  const rounds = getRounds();
  const idx = rounds.indexOf(state.activeRound);
  if (idx > 0) setActiveRound(rounds[idx - 1]);
});
document.getElementById("btn-next-round").addEventListener("click", () => {
  const rounds = getRounds();
  const idx = rounds.indexOf(state.activeRound);
  if (idx < rounds.length - 1) setActiveRound(rounds[idx + 1]);
});

document.getElementById("btn-draft-mode").addEventListener("click", () => {
  state.draft.enabled = !state.draft.enabled;
  if (state.draft.enabled) resetDraft();
  else state.draft.completed = false;
  renderAll();
  const homeEl = document.getElementById("draft-home");
  if (homeEl) homeEl.focus();
});

document.getElementById("draft-panel").addEventListener("click", (e) => {
  const id = e.target.id;
  if (id === "btn-draft-close") {
    state.draft.enabled = false;
    renderAll();
  } else if (id === "btn-draft-confirm") {
    confirmDraftTurn();
  } else if (id === "btn-draft-back") {
    stepDraftBack();
  } else if (id === "btn-draft-restart") {
    resetDraft();
    renderAll();
  }
});

document.getElementById("draft-panel").addEventListener("input", (e) => {
  if (e.target.id !== "draft-home" && e.target.id !== "draft-away") return;
  const homeEl = document.getElementById("draft-home");
  const awayEl = document.getElementById("draft-away");
  updateDraftDuplicateUIView({
    users: state.store.users,
    competitionId: state.activeCompetitionId,
    ctx: getCurrentDraftContext(),
    homeVal: clampDraftInput(homeEl),
    awayVal: clampDraftInput(awayEl),
  });
});

document.getElementById("draft-panel").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.target.id === "draft-home" || e.target.id === "draft-away")) {
    e.preventDefault();
    confirmDraftTurn();
  }
});

const THEME_KEY = "barfc_theme_v1";
function applyTheme(theme) {
  const next = theme === "light" ? "light" : "dark";
  if (document.documentElement?.setAttribute) document.documentElement.setAttribute("data-theme", next);
  return next;
}
try {
  if (typeof localStorage !== "undefined") {
    const savedTheme = localStorage.getItem(THEME_KEY);
    if (savedTheme === "light" || savedTheme === "dark") applyTheme(savedTheme);
  }
} catch {
  // Ignora armazenamento bloqueado
}
document.getElementById("btnTheme").addEventListener("click", () => {
  const root = document.documentElement;
  const next = applyTheme(root.getAttribute("data-theme") === "dark" ? "light" : "dark");
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(THEME_KEY, next);
  } catch {
    // Ignora armazenamento bloqueado
  }
});

async function loadExternalData() {
  if (typeof fetch !== "function") return;
  try {
    const ts = Date.now();
    const [teamsRes, idxRes] = await Promise.all([
      fetch(`./data/teams.json?t=${ts}`, { cache: "no-store" }),
      fetch(`./data/competitions/index.json?t=${ts}`, { cache: "no-store" }),
    ]);
    if (!teamsRes.ok || !idxRes.ok) return;
    const teamsJson = await teamsRes.json();
    const indexJson = await idxRes.json();
    const loadedComps = [];
    for (const entry of indexJson.competitions || []) {
      const r = await fetch(`./${entry.file}?t=${ts}`, { cache: "no-store" });
      if (r.ok) loadedComps.push(await r.json());
    }
    if (Array.isArray(teamsJson) && loadedComps.length) {
      state.teamsById = Object.fromEntries(teamsJson.map((t) => [t.id, t]));
      state.competitions = loadedComps;
      const activeComp = getActiveCompetition();
      state.activeCompetitionId = activeComp.id;
      const rounds = getRounds();
      const preferred = rounds.includes(activeComp.currentRound) ? activeComp.currentRound : null;
      if (!rounds.includes(state.activeRound) || (!state.userChangedRound && preferred != null)) {
        state.activeRound = preferred ?? rounds[rounds.length - 1];
      }
      renderAll();
    }
  } catch {
    // Mantém FALLBACK_TEAMS / FALLBACK_COMPETITIONS quando aberto via file://
  }
}

document.getElementById("btnReload").addEventListener("click", loadExternalData);

document.getElementById("btn-share-link").addEventListener("click", async () => {
  const btn = document.getElementById("btn-share-link");
  const baseUrl = typeof location !== "undefined" ? location.href.split("#")[0] : "";
  const shareUrl = `${baseUrl}${await encodeStoreToHashAsync(state.store)}`;
  await copyTextWithFeedback(
    shareUrl,
    "🔗 Link de compartilhamento copiado!",
    "Copie o link abaixo para abrir seus palpites em outro navegador:",
    () => {
      btn.textContent = "✅ Link copiado!";
      setTimeout(() => { btn.textContent = "🔗 Link"; }, 2500);
    }
  );
});

document.getElementById("btn-export-backup").addEventListener("click", () => {
  const day = new Date().toISOString().slice(0, 10);
  const blob = new Blob([`${JSON.stringify(state.store, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `chutao-barfc-backup-${day}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

const importFileInput = document.getElementById("import-backup-file");
document.getElementById("btn-import-backup").addEventListener("click", () => {
  importFileInput.value = "";
  importFileInput.click();
});
importFileInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const metaEl = document.getElementById("ranking-meta");
  try {
    const parsed = JSON.parse(await file.text());
    const imported = normalizeFullStore(parsed, state.activeCompetitionId) ||
      (Array.isArray(parsed?.u) ? parseCompactStore(JSON.stringify(parsed), state.activeCompetitionId) : null);
    if (!imported) {
      metaEl.textContent = "⚠️ Arquivo de backup inválido.";
      showToast("Arquivo de backup inválido.", "warn");
      return;
    }
    state.store = mergeStores(state.store, imported);
    persistStore(state.store);
    metaEl.textContent = `✅ Backup importado e mesclado (${imported.users.length} participante(s))`;
    showToast(`Backup importado (${imported.users.length} participante(s))`);
    renderAll();
  } catch {
    metaEl.textContent = "⚠️ Não foi possível ler o arquivo JSON.";
    showToast("Não foi possível ler o arquivo JSON.", "warn");
  }
});

if (typeof location !== "undefined" && location.hash?.includes("bolaoz=")) {
  decodeStoreFromHashAsync(location.hash).then((imported) => {
    if (!imported) return;
    state.store = mergeStores(state.store, imported);
    persistStore(state.store);
    if (typeof history !== "undefined" && history.replaceState) {
      history.replaceState(null, "", `${location.pathname}${location.search}`);
    }
    document.getElementById("ranking-meta").textContent = "✅ Palpites restaurados pelo link e salvos neste navegador";
    showToast("✅ Palpites restaurados pelo link!");
    renderAll();
  });
}

const brandLogoSrc = document.getElementById("brand-logo-src");
const brandLogoCompact = document.getElementById("brand-logo-compact");
if (brandLogoSrc?.src && brandLogoCompact) brandLogoCompact.src = brandLogoSrc.src;

document.getElementById("standings-filters").addEventListener("click", (e) => {
  const viewBtn = e.target.closest?.(".filter-pill[data-view]");
  if (viewBtn) {
    state.standingsView = viewBtn.dataset.view || "all";
    renderStandings();
    return;
  }
  const presetBtn = e.target.closest?.(".filter-pill[data-preset]");
  if (presetBtn) {
    state.zonePreset = presetBtn.dataset.preset;
    if (state.showProbs) refreshMonteCarlo();
    else renderStandings();
  }
});

document.getElementById("standings-body").addEventListener("click", (e) => {
  const row = e.target.closest?.("tr[data-team-id]");
  if (!row) return;
  const tid = row.dataset.teamId;
  state.clubFilter = state.clubFilter === tid ? null : tid;
  renderStandings();
  renderRoundControls();
  renderMatches();
});

document.getElementById("btn-clear-club").addEventListener("click", () => {
  state.clubFilter = null;
  renderStandings();
  renderRoundControls();
  renderMatches();
});

document.getElementById("ranking-filters").addEventListener("click", (e) => {
  const btn = e.target.closest?.(".filter-pill[data-scope]");
  if (!btn) return;
  state.rankingScope = btn.dataset.scope || "all";
  renderUserBarAndRanking();
});

document.getElementById("match-filters").addEventListener("click", (e) => {
  const btn = e.target.closest?.(".filter-pill[data-match-filter]");
  if (!btn) return;
  state.matchFilter = btn.dataset.matchFilter || "all";
  renderMatches();
});

document.getElementById("ranking-tabs").addEventListener("click", (e) => {
  const btn = e.target.closest?.(".filter-pill[data-tab]");
  if (!btn) return;
  state.rankingTab = btn.dataset.tab || "table";
  renderUserBarAndRanking();
});

document.getElementById("h2h-panel").addEventListener("change", (e) => {
  if (e.target.id === "h2h-user-a") state.h2hUserAId = e.target.value;
  else if (e.target.id === "h2h-user-b") state.h2hUserBId = e.target.value;
  else if (e.target.id === "h2h-privacy-checkbox") state.h2hPrivacy = Boolean(e.target.checked);
  else return;
  renderUserBarAndRanking();
});

document.getElementById("btn-whatsapp").addEventListener("click", async () => {
  const comp = getActiveCompetition();
  const users = state.store.users;
  const rows = computeUserScoreboard(users, comp, null);
  const highlights = computeRoundHighlights(users, comp, state.activeRound);
  const text = formatWhatsappSummary({
    competition: comp,
    activeRound: state.activeRound,
    activeUser: getActiveUser(),
    rankingRows: rows,
    highlights,
    teamsById: state.teamsById,
  });
  await copyTextWithFeedback(text, "💬 Resumo copiado! Cole no WhatsApp.", "Copie o resumo abaixo para o WhatsApp:");
});

const moreActionsEl = document.getElementById("more-actions");
if (moreActionsEl) {
  moreActionsEl.addEventListener("click", (e) => {
    if (e.target.closest?.(".more-menu-item")) moreActionsEl.open = false;
  });
}

if (state.restoredFromLink) {
  document.getElementById("ranking-meta").textContent = "✅ Palpites restaurados pelo link e salvos neste navegador";
  showToast("✅ Palpites restaurados pelo link!");
}

renderAll();
loadExternalData();
