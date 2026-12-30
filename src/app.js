import { DEFAULT_SCORING, esc, resolveBroadcastClubColor } from "./domain/utils.js";
import {
  isMatchLocked,
  getActiveZones,
  getRelegationLabel,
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
  clonePlain,
} from "./domain/storage.js";
import {
  initCloudSync,
  signInProducer,
  signOutProducer,
  publishCloudStore,
  cancelPendingPublish,
} from "./services/cloud-sync.js";
import { loadStats, getStatsBadgeMeta, resolveStatsTarget } from "./services/stats-adapter.js";
import {
  normalizeInviteCode,
  createGroup,
  findGroupByCode,
  joinGroup,
  saveMemberPrediction,
  updateOwnGroupDisplayName,
  fetchGroupMembers,
  fetchGroupPredictions,
  fetchGroupLeaderboardSnapshot,
  publishGroupLeaderboardSnapshot,
} from "./services/groups-service.js";
import {
  getInviteCodeFromSearch,
  buildGroupInviteUrl,
  renderGroupModalBody,
} from "./components/group-modal.js";
import {
  buildGroupLeaderboardRows,
  renderGroupLeaderboardView,
} from "./components/group-leaderboard-view.js";
import { runViewTransition, animateStandingsReorder } from "./animations/broadcast-motion.js";
import { renderTeamLogo } from "./components/team-logo.js";
import { renderStandingsView } from "./components/standings-view.js";
import { renderMatchesView } from "./components/matches-view.js";
import { renderDraftPanelView, updateDraftDuplicateUIView } from "./components/draft-panel.js";
import { renderRankingView } from "./components/ranking-view.js";
import { computeClubRadarMetrics, computeTopProbBars } from "./charts/chart-data.js";
import { renderEvolutionSmartView } from "./charts/bump-chart.js";
import { renderRadarChartView } from "./charts/radar-chart.js";
import { renderProbsBarChartView } from "./charts/probs-bar-chart.js";
import { getChartThemeTokens, hasECharts, ensureEChartsLoaded } from "./charts/chart-adapter.js";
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

const cloudState = {
  status: "local",
  user: null,
  lastDoc: null,
  localOverride: false,
  overrideToastShown: false,
};

function updateCloudUI() {
  const badge = document.getElementById("cloud-status-badge");
  const authBtn = document.getElementById("btn-menu-auth");
  const backBtn = document.getElementById("btn-back-to-cloud");
  if (authBtn) {
    authBtn.textContent = cloudState.user
      ? `🚪 Sair (${cloudState.user.displayName})`
      : "🔐 Área da Produção (Login)";
  }
  if (backBtn) {
    backBtn.hidden = Boolean(cloudState.user || !cloudState.lastDoc || !cloudState.localOverride);
  }
  const inGroup = Boolean(cloudState.user && groupState.activeGroup);
  renderGroupSaveFooter();
  if (document.documentElement?.setAttribute && document.documentElement?.removeAttribute) {
    if (inGroup) document.documentElement.setAttribute("data-in-group", "true");
    else document.documentElement.removeAttribute("data-in-group");
  }
  if (!badge) return;
  badge.classList.remove("live", "producer", "group", "offline", "local");
  const modeBanner = document.getElementById("active-mode-banner");
  if (modeBanner) {
    if (inGroup) {
      modeBanner.hidden = false;
      modeBanner.className = "active-mode-banner group";
      const saveLabel = groupState.loading
        ? "⏳ Salvando..."
        : groupState.dirty
          ? "💾 Salvar no grupo"
          : "✓ Salvo no grupo";
      const saveCls = groupState.dirty ? "btn-primary" : "btn-surface";
      modeBanner.innerHTML = `<span>👥 <strong>MODO GRUPO:</strong> ${esc(groupState.activeGroup.name)} (${esc(groupState.activeGroup.inviteCode)}) • seus palpites vão para o grupo ao salvar.</span><div class="group-actions"><button type="button" class="btn ${saveCls} btn-icon" id="btn-mode-save-group" ${groupState.loading ? "disabled" : ""}>${saveLabel}</button><button type="button" class="btn btn-surface btn-icon" id="btn-mode-exit-group" title="Alternar para ver os palpites e ranking dos apresentadores (seus dados do grupo são mantidos)">⇄ Ver Apresentadores</button></div>`;
    } else if (cloudState.user) {
      modeBanner.hidden = false;
      modeBanner.className = "active-mode-banner official";
      const backLabel = groupState.recentGroups.length === 1
        ? `⇄ Voltar para ${esc(groupState.recentGroups[0].name.slice(0, 18))}`
        : "👥 Meus Grupos";
      modeBanner.innerHTML = `<span>🎙️ <strong>Visualizando Apresentadores</strong> • edições oficiais exigem permissão da produção.</span><button type="button" class="btn btn-surface btn-icon" id="btn-mode-open-groups">${backLabel}</button>`;
    } else {
      modeBanner.hidden = true;
      modeBanner.innerHTML = "";
    }
  }
  if (cloudState.user) {
    badge.classList.add(groupState.activeGroup ? "group" : "producer");
    badge.textContent = groupState.activeGroup ? `👥 ${groupState.activeGroup.name.slice(0, 14)}` : "👤 Conectado";
    badge.title = groupState.activeGroup
      ? `Grupo ativo: ${groupState.activeGroup.name} (${groupState.activeGroup.inviteCode}) — não altera o bolão oficial`
      : `Conectado como ${cloudState.user.displayName || "conta Google"} (publicação no bolão oficial se autorizado)`;
  } else if (cloudState.status === "live" && cloudState.localOverride) {
    badge.classList.add("local");
    badge.textContent = "✏️ Simulação local";
    badge.title = "Suas alterações ficam apenas neste navegador e não mudam o bolão oficial";
  } else if (cloudState.status === "live") {
    badge.classList.add("live");
    badge.textContent = "🟢 Ao vivo (nuvem)";
    badge.title = "Sincronizado em tempo real com os dados oficiais do programa";
  } else if (cloudState.status === "offline") {
    badge.classList.add("offline");
    badge.textContent = "⚠️ Nuvem indisponível";
    badge.title = "Usando base local até a conexão voltar";
  } else if (cloudState.status === "connecting") {
    badge.classList.add("local");
    badge.textContent = "⏳ Conectando...";
  } else {
    badge.classList.add("local");
    badge.textContent = "🟡 Modo local";
  }
}

function getActivePicks() {
  if (cloudState.user && groupState.activeGroup) {
    if (!groupState.myPicksByCompetition || typeof groupState.myPicksByCompetition !== "object") {
      groupState.myPicksByCompetition = {};
    }
    if (!groupState.myPicksByCompetition[state.activeCompetitionId]) {
      groupState.myPicksByCompetition[state.activeCompetitionId] = {};
    }
    return groupState.myPicksByCompetition[state.activeCompetitionId];
  }
  return getUserPicks(getActiveUser());
}

function renderGroupSaveFooter() {
  const el = document.getElementById("group-save-footer");
  if (!el) return;
  const inGroup = Boolean(cloudState.user && groupState.activeGroup && !state.tvMode);
  el.hidden = !inGroup;
  if (!inGroup) {
    el.innerHTML = "";
    return;
  }
  const comp = getActiveCompetition();
  const picks = getActivePicks();
  const roundMatches = comp.matches.filter((m) => m.round === state.activeRound);
  const filled = roundMatches.filter((m) => {
    const p = picks[m.id];
    return (p && p.home !== "" && p.away !== "") || m.status === "FINISHED";
  }).length;
  const saveLabel = groupState.loading
    ? "⏳ Salvando..."
    : groupState.dirty
      ? "💾 Salvar no grupo"
      : "✓ Salvo no grupo";
  const saveCls = groupState.dirty ? "btn-primary" : "btn-surface";
  el.innerHTML = `<span>📋 <strong>${filled}/${roundMatches.length}</strong> jogo(s) preenchido(s) na ${state.activeRound}ª rodada</span><button type="button" class="btn ${saveCls} btn-icon" id="btn-footer-save-group" ${groupState.loading ? "disabled" : ""}>${saveLabel}</button>`;
}

function applyCloudDoc(docData, { force = false } = {}) {
  if (!docData) return;
  const normalized = normalizeFullStore(docData, state.activeCompetitionId);
  if (!normalized) return;
  if (!force && cloudState.localOverride && !cloudState.user) return;
  if (!force && cloudState.user && groupState.activeGroup) return;
  state.store = normalized;
  if (docData.activeCompetitionId && state.competitions.some((c) => c.id === docData.activeCompetitionId)) {
    state.activeCompetitionId = docData.activeCompetitionId;
  }
  const nextRound = Number(docData.activeRound);
  if (Number.isInteger(nextRound) && getRounds().includes(nextRound)) {
    state.activeRound = nextRound;
  }
  state.probs = null;
  saveStore(state.store, { silent: true });
  renderAll();
  broadcastLiveState();
}

function persistStore(store, opts = {}) {
  const ok = saveStore(store, { ...opts, onFeedback: showSaveFeedback });
  if (!opts.fromCloud && !opts.silent) {
    if (cloudState.user && !groupState.activeGroup) {
      publishCloudStore(
        {
          users: store.users,
          activeUserId: store.activeUserId,
          activeCompetitionId: state.activeCompetitionId,
          activeRound: state.activeRound,
        },
        {
          onSaved: () => {
            const el = document.getElementById("save-indicator");
            if (el) el.textContent = "☁️ Publicado na nuvem";
          },
          onError: (err) => {
            const msg = String(err?.code || err?.message || "");
            if (msg.includes("permission-denied")) {
              showToast("Conta Google sem permissão para editar o bolão oficial.", "warn");
            } else {
              showToast("Salvo localmente; falha ao publicar na nuvem.", "warn");
            }
          },
        }
      );
    } else if (groupState.activeGroup) {
      if (!groupState.dirty) {
        groupState.dirty = true;
        updateCloudUI();
      }
    } else if (cloudState.lastDoc) {
      cloudState.localOverride = true;
      updateCloudUI();
      if (!cloudState.overrideToastShown) {
        cloudState.overrideToastShown = true;
        showToast("Simulação local — não altera os dados oficiais do programa.");
      }
    }
  }
  return ok;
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

function getLatestCompletedRound(comp) {
  const matches = comp?.matches || [];
  const rounds = [...new Set(matches.map((m) => m.round).filter((r) => r != null))].sort((a, b) => a - b);
  let latest = null;
  for (const r of rounds) {
    const rm = matches.filter((m) => m.round === r);
    if (rm.length && rm.every((m) => m.status === "FINISHED")) latest = r;
  }
  return latest ?? comp?.currentRound ?? rounds[0] ?? 1;
}

const state = {
  teamsById: Object.fromEntries(FALLBACK_TEAMS.map((t) => [t.id, t])),
  competitions: [...FALLBACK_COMPETITIONS],
  activeCompetitionId: activeCompId,
  activeRound: getLatestCompletedRound(initialComp),
  standingsView: "all",
  standingsMode: "official",
  zonePreset: initialComp?.rules?.defaultZonePreset || null,
  rankingScope: "all",
  rankingTab: "table",
  matchFilter: "all",
  h2hUserAId: null,
  h2hUserBId: null,
  h2hSource: "studio",
  h2hPrivacy: false,
  clubFilter: null,
  clubPage: 1,
  showProbs: false,
  probs: null,
  stats: null,
  statsMeta: { source: "simulation-fallback", updatedAt: null },
  statsByCompId: {},
  statsMetaByCompId: {},
  compIndexMetaById: {},
  userChangedRound: false,
  store: initialStore,
  restoredFromLink,
  draft: { enabled: false, matchIdx: 0, stepIdx: 0, completed: false },
  tvMode: false,
  tvScene: "0",
  tvBarOpen: false,
  bgMode: "default",
  tvScale: "normal",
  tvGroupSource: "studio",
  tvGroupSnapshot: null,
  evoMode: "position",
  probChartMode: "title",
  heroMatchId: null,
  radarHomeId: null,
  radarAwayId: null,
};

let lowerThirdTimer = null;
let lowerThirdHideTimer = null;
let lastRenderedEventTs = 0;
function showLowerThird(evt) {
  const el = document.getElementById("tv-lower-third");
  if (!el || !evt || !evt.ts || evt.ts === lastRenderedEventTs) return;
  lastRenderedEventTs = evt.ts;
  const h = state.teamsById[evt.homeId] || { id: evt.homeId, name: evt.homeName || evt.homeId };
  const a = state.teamsById[evt.awayId] || { id: evt.awayId, name: evt.awayName || evt.awayId };
  el.innerHTML = `
    <span class="lt-kicker">⚡ PLACAR ATUALIZADO</span>
    <span class="lt-teams">${renderTeamLogo(h, "sm")} <strong>${esc(h.name)}</strong> <span class="lt-score">${esc(evt.homeScore)} × ${esc(evt.awayScore)}</span> <strong>${esc(a.name)}</strong> ${renderTeamLogo(a, "sm")}</span>
    ${evt.note ? `<span class="lt-note">${esc(evt.note)}</span>` : ""}
  `;
  clearTimeout(lowerThirdTimer);
  clearTimeout(lowerThirdHideTimer);
  el.hidden = false;
  el.classList.remove("show");
  void el.offsetWidth;
  el.classList.add("show");
  lowerThirdTimer = setTimeout(() => {
    el.classList.remove("show");
    lowerThirdHideTimer = setTimeout(() => { el.hidden = true; }, 300);
  }, 4500);
}

const undoStack = [];
function updateUndoButton() {
  const btn = document.getElementById("btn-undo");
  if (btn) btn.disabled = undoStack.length === 0;
}
function pushUndoSnapshot() {
  undoStack.push(JSON.stringify(state.store));
  if (undoStack.length > 5) undoStack.shift();
  updateUndoButton();
}
function restoreUndoSnapshot() {
  if (!undoStack.length) return;
  const raw = undoStack.pop();
  const prev = normalizeFullStore(JSON.parse(raw), state.activeCompetitionId);
  if (!prev) return;
  state.store = prev;
  state.probs = null;
  persistStore(state.store);
  updateUndoButton();
  renderAll();
  broadcastLiveState();
  showToast("↩️ Última ação desfeita!");
}

const LIVE_CHANNEL_NAME = "barfc_live_v1";
const liveChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel(LIVE_CHANNEL_NAME) : null;
let applyingRemoteLive = false;

function buildLiveSnapshot(extra = {}) {
  const theme = document.documentElement?.getAttribute?.("data-theme") === "light" ? "light" : "dark";
  return {
    type: "barfc-live-state",
    store: state.store,
    activeCompetitionId: state.activeCompetitionId,
    activeRound: state.activeRound,
    standingsView: state.standingsView,
    standingsMode: state.standingsMode,
    zonePreset: state.zonePreset,
    rankingScope: state.rankingScope,
    rankingTab: state.rankingTab,
    matchFilter: state.matchFilter,
    h2hUserAId: state.h2hUserAId,
    h2hUserBId: state.h2hUserBId,
    h2hPrivacy: state.h2hPrivacy,
    clubFilter: state.clubFilter,
    clubPage: state.clubPage,
    showProbs: state.showProbs,
    probs: state.probs,
    tvScene: state.tvScene,
    tvScale: state.tvScale,
    tvGroupSource: state.tvGroupSource,
    tvGroupSnapshot: state.tvGroupSnapshot,
    evoMode: state.evoMode,
    probChartMode: state.probChartMode,
    heroMatchId: state.heroMatchId,
    radarHomeId: state.radarHomeId,
    radarAwayId: state.radarAwayId,
    theme,
    ...extra,
  };
}

function broadcastLiveState(extra = {}) {
  if (!liveChannel || applyingRemoteLive || state.tvMode) return;
  try {
    liveChannel.postMessage(buildLiveSnapshot(extra));
  } catch {
    // Ignora falha de serialização
  }
}

function applyTvAttributes() {
  const root = document.documentElement;
  if (!root?.setAttribute || !root?.removeAttribute) return;
  if (state.tvMode) {
    root.setAttribute("data-tv", "true");
    root.setAttribute("data-scene", String(state.tvScene || "0"));
  } else {
    root.removeAttribute("data-tv");
    root.removeAttribute("data-scene");
  }
  if (state.bgMode === "transparent" || state.bgMode === "chroma") {
    root.setAttribute("data-bg", state.bgMode);
  } else {
    root.removeAttribute("data-bg");
  }
  if (state.tvScale === "lg") {
    root.setAttribute("data-scale", "lg");
  } else {
    root.removeAttribute("data-scale");
  }
  const scaleBtn = document.getElementById("btn-tv-scale");
  if (scaleBtn) scaleBtn.classList.toggle("btn-primary", state.tvScale === "lg");
  const bar = document.getElementById("tv-operator-bar");
  if (bar) bar.hidden = state.tvMode || !state.tvBarOpen;
  const tvBtn = document.getElementById("btn-tv-mode");
  if (tvBtn) tvBtn.classList.toggle("btn-primary", state.tvBarOpen || state.tvMode);
  const exitPreviewBtn = document.getElementById("btn-exit-tv-preview");
  if (exitPreviewBtn) exitPreviewBtn.hidden = !(state.tvMode && !isStandaloneTvTab);
  const shortcutsHint = document.getElementById("tv-shortcuts-hint");
  if (shortcutsHint) shortcutsHint.hidden = !(state.tvMode && isStandaloneTvTab);
  const sceneBtns = document.getElementById("tv-scene-buttons");
  if (sceneBtns?.querySelectorAll) {
    sceneBtns.querySelectorAll(".filter-pill[data-scene]").forEach((p) => {
      p.classList.toggle("active", p.dataset.scene === String(state.tvScene));
    });
  }
}

const SCENE_TO_TAB = { "3": "table", "4": "evolution", "5": "h2h", "6": "analytics" };

function setTvScene(scene, { broadcast = true } = {}) {
  const s = String(scene);
  if (!["0", "1", "2", "3", "4", "5", "6"].includes(s)) return;
  const changed = state.tvScene !== s;
  state.tvScene = s;
  if (SCENE_TO_TAB[s]) {
    state.rankingTab = s === "3" && state.tvGroupSource !== "studio" ? "groups" : SCENE_TO_TAB[s];
  }
  if (isStandaloneTvTab && typeof history !== "undefined" && typeof location !== "undefined") {
    const qs = new URLSearchParams(location.search);
    qs.set("scene", s);
    try { history.replaceState(null, "", `${location.pathname}?${qs.toString()}${location.hash || ""}`); } catch { /* noop */ }
  }
  const apply = () => {
    applyTvAttributes();
    renderAll();
  };
  if (changed) runViewTransition(apply);
  else apply();
  if (broadcast) broadcastLiveState();
}

function openTvWindow(bg = "") {
  if (typeof window === "undefined" || typeof location === "undefined") return;
  const params = new URLSearchParams({ mode: "tv", scene: state.tvScene && state.tvScene !== "0" ? state.tvScene : "1" });
  if (bg) params.set("bg", bg);
  const url = `${location.pathname}?${params.toString()}`;
  window.open(url, "_blank", "noopener");
}

function applyRemoteSnapshot(msg) {
  if (!msg || msg.type !== "barfc-live-state" || !state.tvMode) return;
  const prevScene = state.tvScene;
  const sceneChanged = msg.tvScene !== undefined && String(msg.tvScene) !== prevScene;
  applyingRemoteLive = true;
  const commit = () => {
    try {
      if (msg.store) state.store = normalizeFullStore(msg.store, msg.activeCompetitionId || state.activeCompetitionId) || state.store;
      if (msg.activeCompetitionId) state.activeCompetitionId = msg.activeCompetitionId;
      if (msg.activeRound != null) state.activeRound = msg.activeRound;
      if (msg.standingsView) state.standingsView = msg.standingsView;
      if (msg.standingsMode === "official" || msg.standingsMode === "simulated") state.standingsMode = msg.standingsMode;
      if (msg.tvGroupSource !== undefined) state.tvGroupSource = msg.tvGroupSource;
      if (msg.tvGroupSnapshot !== undefined) state.tvGroupSnapshot = msg.tvGroupSnapshot;
      if (msg.zonePreset !== undefined) state.zonePreset = msg.zonePreset;
      if (msg.rankingScope) state.rankingScope = msg.rankingScope;
      if (!isStandaloneTvTab && msg.rankingTab) state.rankingTab = msg.rankingTab;
      if (msg.matchFilter) state.matchFilter = msg.matchFilter;
      if (msg.h2hUserAId !== undefined) state.h2hUserAId = msg.h2hUserAId;
      if (msg.h2hUserBId !== undefined) state.h2hUserBId = msg.h2hUserBId;
      if (msg.h2hPrivacy !== undefined) state.h2hPrivacy = Boolean(msg.h2hPrivacy);
      if (msg.clubFilter !== undefined) state.clubFilter = msg.clubFilter;
      if (msg.clubPage != null) state.clubPage = Number(msg.clubPage) || 1;
      if (msg.showProbs !== undefined) state.showProbs = Boolean(msg.showProbs);
      if (msg.probs !== undefined) state.probs = msg.probs;
      if (msg.tvScale === "lg" || msg.tvScale === "normal") state.tvScale = msg.tvScale;
      if (msg.evoMode) state.evoMode = msg.evoMode;
      if (msg.probChartMode) state.probChartMode = msg.probChartMode;
      if (msg.heroMatchId !== undefined) state.heroMatchId = msg.heroMatchId;
      if (msg.radarHomeId !== undefined) state.radarHomeId = msg.radarHomeId;
      if (msg.radarAwayId !== undefined) state.radarAwayId = msg.radarAwayId;
      if (!isStandaloneTvTab && msg.tvScene !== undefined) state.tvScene = String(msg.tvScene);
      if (msg.theme && document.documentElement?.setAttribute) {
        document.documentElement.setAttribute("data-theme", msg.theme === "light" ? "light" : "dark");
      }
      applyTvAttributes();
      renderAll();
      if (msg.scoreEvent) showLowerThird(msg.scoreEvent);
    } finally {
      applyingRemoteLive = false;
    }
  };
  if (sceneChanged) runViewTransition(commit);
  else commit();
}

let isStandaloneTvTab = false;
if (typeof location !== "undefined" && typeof URLSearchParams === "function") {
  const qs = new URLSearchParams(location.search);
  if (qs.get("mode") === "tv") {
    state.tvMode = true;
    isStandaloneTvTab = true;
  }
  const sc = qs.get("scene");
  if (sc && ["0", "1", "2", "3", "4", "5", "6"].includes(sc)) {
    state.tvScene = sc;
    if (SCENE_TO_TAB[sc]) state.rankingTab = SCENE_TO_TAB[sc];
  }
  const bg = qs.get("bg");
  if (bg === "transparent" || bg === "chroma") state.bgMode = bg;
  if (qs.get("scale") === "lg") state.tvScale = "lg";
}

if (liveChannel) {
  liveChannel.addEventListener("message", (e) => {
    if (e.data?.type === "barfc-live-request" && !state.tvMode) {
      broadcastLiveState();
      return;
    }
    applyRemoteSnapshot(e.data);
  });
}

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
  const isTableTab = state.rankingTab === "table";
  const deltas = isTableTab && state.rankingScope === "all" ? computeRankingDeltas(users, comp) : {};
  const highlights = isTableTab
    ? computeRoundHighlights(users, comp, state.rankingScope === "round" ? state.activeRound : null)
    : null;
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
  if (cloudState.user && groupState.activeGroup) {
    const summaryEl = document.getElementById("user-summary");
    if (summaryEl) {
      const myName = (groupLbState.groupId === groupState.activeGroup.id && groupLbState.myGroupName)
        || cloudState.user.displayName
        || "Participante";
      const myUser = { id: cloudState.user.uid, name: myName, picksByCompetition: groupState.myPicksByCompetition || {} };
      const myRow = computeUserScoreboard([myUser], comp, state.rankingScope === "round" ? state.activeRound : null)[0]
        || { pts: 0, cravadas: 0, vencedores: 0, isoladas: 0 };
      summaryEl.innerHTML =
        `<span><strong>${esc(myName)}</strong>:</span>` +
        `<span><strong>${myRow.pts}</strong> pts</span>` +
        `<span>🎯 ${myRow.cravadas}</span>` +
        `<span>✅ ${myRow.vencedores}</span>` +
        `<span>❌ ${myRow.isoladas}</span>`;
    }
  }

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
  const analyticsPanel = document.getElementById("analytics-panel");
  const groupLbPanel = document.getElementById("group-leaderboard-panel");
  const showGroupInTv = state.tvMode && state.tvScene === "3" && state.tvGroupSource !== "studio";
  const activeTabNow = showGroupInTv ? "groups" : state.rankingTab;
  if (rankFilters) rankFilters.hidden = activeTabNow !== "table";
  if (rankMeta) rankMeta.hidden = activeTabNow !== "table";
  if (tablePanel) tablePanel.hidden = activeTabNow !== "table";
  if (evoPanel) evoPanel.hidden = activeTabNow !== "evolution";
  if (h2hPanel) h2hPanel.hidden = activeTabNow !== "h2h";
  if (analyticsPanel) analyticsPanel.hidden = activeTabNow !== "analytics";
  if (groupLbPanel) groupLbPanel.hidden = activeTabNow !== "groups";
  if (activeTabNow === "groups" && groupLbPanel) {
    const snap = showGroupInTv ? state.tvGroupSnapshot : null;
    const isCurrent = !showGroupInTv && groupLbState.groupId === groupState.activeGroup?.id;
    const selectedId = isCurrent ? groupLbState.selectedMemberId : null;
    const selectedPicks = selectedId ? (groupLbState.predictionsById[selectedId] || {}) : null;
    const canViewOpenPicks = !groupState.activeGroup?.hideOpenPicks
      || groupLbState.isAdmin
      || (cloudState.user && selectedId === cloudState.user.uid);
    groupLbPanel.innerHTML = renderGroupLeaderboardView({
      group: snap?.group || groupState.activeGroup,
      rows: snap ? snap.rows : (isCurrent ? groupLbState.rows : []),
      source: snap ? "snapshot" : (isCurrent ? groupLbState.source : "empty"),
      updatedAt: snap ? snap.updatedAt : (isCurrent ? groupLbState.updatedAt : ""),
      loading: showGroupInTv ? false : groupLbState.loading,
      error: showGroupInTv ? "" : groupLbState.error,
      isAdmin: showGroupInTv ? false : groupLbState.isAdmin,
      isTop10Only: showGroupInTv,
      tvMode: showGroupInTv,
      selectedMemberId: selectedId,
      selectedMemberPicks: selectedPicks,
      competition: showGroupInTv ? null : getActiveCompetition(),
      activeRound: state.activeRound,
      teamsById: state.teamsById,
      canViewOpenPicks,
    });
  }

  if (state.rankingTab === "evolution") {
    renderEvolutionSmartView({ evolution: computeEvolutionSeries(users, comp), mode: state.evoMode });
  } else if (state.rankingTab === "h2h") {
    const hasGroupOption = Boolean(cloudState.user && groupState.activeGroup);
    const useGroupH2h = hasGroupOption && state.h2hSource === "group";
    const groupUsers = useGroupH2h && groupLbState.groupId === groupState.activeGroup.id
      ? groupLbState.rows.map((r) => ({
          id: r.id,
          name: r.name,
          picksByCompetition: groupLbState.predictionsById[r.id] || {},
        }))
      : [];
    const pool = useGroupH2h ? groupUsers : users;
    const defaultA = useGroupH2h
      ? (pool.find((u) => u.id === cloudState.user?.uid) || pool[0])
      : user;
    const userA = pool.find((u) => u.id === state.h2hUserAId) || defaultA;
    const userB = pool.find((u) => u.id === state.h2hUserBId && u.id !== userA?.id)
      || pool.find((u) => u.id !== userA?.id)
      || userA;
    if (userA) state.h2hUserAId = userA.id;
    if (userB) state.h2hUserBId = userB.id;
    const h2hPrivacy = useGroupH2h
      ? Boolean(groupState.activeGroup?.hideOpenPicks && !groupLbState.isAdmin)
      : state.h2hPrivacy;
    renderHeadToHeadView({
      users: pool,
      userA,
      userB,
      activeRound: state.activeRound,
      teamsById: state.teamsById,
      data: userA && userB ? computeHeadToHead(userA, userB, comp, state.activeRound) : { matches: [], summary: { aPts: 0, bPts: 0, aCravadas: 0, bCravadas: 0, aWins: 0, bWins: 0, ties: 0, diffs: 0 } },
      privacy: h2hPrivacy,
      h2hSource: useGroupH2h ? "group" : "studio",
      hasGroupOption,
    });
  } else if (state.rankingTab === "analytics") {
    renderAnalyticsPanel(comp, getActivePicks());
  }
}

function pickFeaturedRoundMatch(comp, round, officialPosById) {
  const candidates = (comp.matches || []).filter((m) => m.round === round && m.home && m.away);
  if (!candidates.length) return comp.matches?.[0] || null;
  return [...candidates].sort((a, b) => {
    const scoreA = (officialPosById[a.home] || 15) + (officialPosById[a.away] || 15);
    const scoreB = (officialPosById[b.home] || 15) + (officialPosById[b.away] || 15);
    return scoreA - scoreB;
  })[0];
}

function renderAnalyticsPanel(comp, picks) {
  const panel = document.getElementById("analytics-panel");
  if (!panel) return;

  const { table: officialTable } = getOfficialStandings("all");
  const officialPosById = Object.fromEntries(officialTable.map((t, i) => [t.id, i + 1]));
  const roundMatches = (comp.matches || []).filter((m) => m.round === state.activeRound && m.home && m.away);
  const featured = roundMatches.find((m) => m.id === state.heroMatchId)
    || pickFeaturedRoundMatch(comp, state.activeRound, officialPosById);
  const ids = comp.teamIds || [];
  if (!state.radarHomeId || !ids.includes(state.radarHomeId)) state.radarHomeId = featured?.home || ids[0] || "";
  if (!state.radarAwayId || !ids.includes(state.radarAwayId)) state.radarAwayId = featured?.away || ids[1] || ids[0] || "";

  if (!state.probs) {
    const zones = getActiveZones(comp, state.zonePreset);
    state.probs = runMonteCarlo(comp, picks, 1000, zones, Math.random, { teamsById: state.teamsById, externalStats: state.stats });
  }

  const isDark = getChartThemeTokens().isDark;
  const fHome = featured ? (state.teamsById[featured.home] || { id: featured.home, name: featured.home }) : null;
  const fAway = featured ? (state.teamsById[featured.away] || { id: featured.away, name: featured.away }) : null;
  const fH2hKey = featured ? [String(featured.home), String(featured.away)].sort().join("_") : "";
  const fH2h = fH2hKey ? state.stats?.h2h?.[fH2hKey] : null;
  const fHomeStats = fHome ? state.stats?.clubs?.[fHome.id] : null;
  const fAwayStats = fAway ? state.stats?.clubs?.[fAway.id] : null;
  const heroChips = [];
  if (fH2h?.total) {
    heroChips.push(`H2H: ${fH2h.wins[fHome.id] || 0}V / ${fH2h.draws || 0}E / ${fH2h.wins[fAway.id] || 0}V`);
    const last = fH2h.last?.[fH2h.last.length - 1];
    if (last) heroChips.push(`Últ.: ${last.home} ${last.hg}×${last.ag} ${last.away}`);
  }
  if (fHomeStats?.played && fAwayStats?.played) {
    heroChips.push(`CS: ${fHomeStats.cleanSheets || 0} × ${fAwayStats.cleanSheets || 0}`);
  }
  if (typeof fHomeStats?.possessionPct === "number" && typeof fAwayStats?.possessionPct === "number") {
    heroChips.push(`Posse: ${fHomeStats.possessionPct}% × ${fAwayStats.possessionPct}%`);
  }
  const heroExtraHtml = heroChips.length ? `<span>${esc(heroChips.join(" • "))}</span>` : "";
  const heroMatchOpts = roundMatches.length > 1
    ? `<select id="hero-match-select" class="hero-match-select" aria-label="Escolher jogo da rodada">${roundMatches.map((m) => {
        const hm = state.teamsById[m.home]?.name || m.home;
        const am = state.teamsById[m.away]?.name || m.away;
        return `<option value="${esc(m.id)}" ${m.id === featured?.id ? "selected" : ""}>${esc(hm)} × ${esc(am)}</option>`;
      }).join("")}</select>`
    : "";
  const heroHtml = featured && fHome && fAway ? `
    <div class="hero-duel" style="--home-color:${resolveBroadcastClubColor(fHome.color, isDark)};--away-color:${resolveBroadcastClubColor(fAway.color, isDark, "#38bdf8")}">
      <span class="hero-kicker">🔥 Duelo da ${state.activeRound}ª Rodada</span>
      <div class="hero-teams">
        <span class="hero-side">${renderTeamLogo(fHome, "lg")} <strong>${esc(fHome.name)}</strong> <span class="pos-pill">${officialPosById[fHome.id] || "—"}º</span></span>
        <span class="vs">×</span>
        <span class="hero-side"><span class="pos-pill">${officialPosById[fAway.id] || "—"}º</span> <strong>${esc(fAway.name)}</strong> ${renderTeamLogo(fAway, "lg")}</span>
      </div>
      <div class="hero-meta">
        <span>${esc(featured.dateLabel || "")}</span>
        ${heroExtraHtml}
        ${heroMatchOpts}
        <button type="button" class="filter-pill hero-btn" id="btn-hero-radar" data-home="${esc(fHome.id)}" data-away="${esc(fAway.id)}">🎯 Comparar no Radar</button>
      </div>
    </div>
  ` : "";

  const teamOpts = (selId) => ids
    .map((id) => `<option value="${esc(id)}" ${id === selId ? "selected" : ""}>${esc(state.teamsById[id]?.name || id)}</option>`)
    .join("");

  const relLabel = getRelegationLabel(comp, ids.length);
  const pMode = state.probChartMode || "title";
  const pLabel = pMode === "z4" ? `Risco de ${relLabel}` : pMode === "lib" ? `Vaga ${state.zonePreset || "G-6"}` : "Chance de Título";

  const finishedCount = (comp.matches || []).filter((m) => m.status === "FINISHED").length;
  const simPicksCount = Object.values(picks || {}).filter((p) => p && p.home !== "" && p.away !== "").length;
  const hasRealClubStats = Boolean(
    state.stats?.clubs?.[state.radarHomeId]?.possessionPct != null &&
    state.stats?.clubs?.[state.radarAwayId]?.possessionPct != null
  );
  const hasAnyData = finishedCount > 0 || simPicksCount > 0 || hasRealClubStats;
  const dataNoticeHtml = !hasAnyData
    ? `<div class="group-alert warn">⏳ <strong>Aguardando dados reais:</strong> ainda não há jogos encerrados nem palpites preenchidos na temporada ${esc(comp.season)}. Assim que os primeiros jogos terminarem (ou você simular uma rodada), o Radar e as Probabilidades exibirão projeções reais.</div>`
    : (finishedCount < 30
      ? `<div class="group-alert info">ℹ️ <strong>Base inicial:</strong> cálculo feito com ${finishedCount} jogo(s) oficial(is) e ${simPicksCount} palpite(s) — as projeções ficam mais precisas com o avanço das rodadas.</div>`
      : "");

  panel.innerHTML = `
    ${dataNoticeHtml}
    ${heroHtml}
    <div class="analytics-grid">
      <div class="analytics-card" id="analytics-radar-card">
        <div class="chart-mode-row">
          <span class="chart-kicker">🎯 Radar de Confronto</span>
          <div class="radar-selectors">
            <select id="radar-home-select" aria-label="Clube mandante">${teamOpts(state.radarHomeId)}</select>
            <span class="vs">×</span>
            <select id="radar-away-select" aria-label="Clube visitante">${teamOpts(state.radarAwayId)}</select>
          </div>
        </div>
        <div id="echarts-radar-canvas" class="echarts-box"></div>
      </div>
      <div class="analytics-card" id="analytics-probs-card">
        <div class="chart-mode-row">
          <span class="chart-kicker">📊 ${esc(pLabel)} (${state.probs?.iterations || 1000}×)</span>
          <div class="chart-mode-pills" id="prob-mode-pills" role="group" aria-label="Métrica de probabilidade">
            <button type="button" class="filter-pill ${pMode === "title" ? "active" : ""}" data-prob-mode="title">Título</button>
            <button type="button" class="filter-pill ${pMode === "lib" ? "active" : ""}" data-prob-mode="lib">${esc(state.zonePreset || "G-6")}</button>
            <button type="button" class="filter-pill ${pMode === "z4" ? "active" : ""}" data-prob-mode="z4">${esc(relLabel)}</button>
          </div>
        </div>
        <div id="echarts-probs-canvas" class="echarts-box"></div>
      </div>
    </div>
  `;

  const radarCanvas = document.getElementById("echarts-radar-canvas");
  const probsCanvas = document.getElementById("echarts-probs-canvas");
  if (!hasAnyData) {
    const emptyHtml = (icon, title, sub) =>
      `<div class="empty-state" style="height:100%;display:flex;flex-direction:column;justify-content:center;"><div class="empty-icon">${icon}</div><div class="empty-title">${title}</div><div class="empty-sub">${sub}</div></div>`;
    if (radarCanvas) radarCanvas.innerHTML = emptyHtml("🎯", "Radar aguardando dados", "Sem jogos encerrados ou palpites ainda para comparar ataque, defesa e forma.");
    if (probsCanvas) probsCanvas.innerHTML = emptyHtml("📊", "Probabilidades aguardando base real", "Evitamos exibir porcentagens aleatórias antes dos primeiros jogos ou palpites.");
    return;
  }

  if (!hasECharts()) {
    ensureEChartsLoaded().then((ok) => { if (ok) renderUserBarAndRanking(); });
  }
  const radarData = computeClubRadarMetrics(state.radarHomeId, state.radarAwayId, comp, picks, state.teamsById, state.stats);
  renderRadarChartView(radarCanvas, radarData);

  const { table } = computeStandings(comp, picks, "all", { teamsById: state.teamsById });
  const bars = computeTopProbBars(state.probs, table, pMode, 8, isDark);
  renderProbsBarChartView(probsCanvas, bars, pMode);
}

function renderStandings() {
  const comp = getActiveCompetition();
  const view = state.standingsView || "all";
  const official = getOfficialStandings(view);
  const officialPosById = Object.fromEntries(official.table.map((t, i) => [t.id, i + 1]));

  const isOfficialMode = state.standingsMode === "official";
  const picks = isOfficialMode ? {} : getActivePicks();
  const { table, simulatedRoundMatches } = isOfficialMode
    ? { table: official.table, simulatedRoundMatches: 0 }
    : computeStandings(comp, picks, view, { teamsById: state.teamsById });
  const roundMatches = comp.matches.filter((m) => m.round === state.activeRound);
  const simCount = roundMatches.filter((m) => {
    const off = m.score?.regular;
    const locked = isMatchLocked(m) && off?.home != null && off?.away != null;
    if (locked) return true;
    if (isOfficialMode) return false;
    const p = picks[m.id];
    return p && p.home !== "" && p.away !== "";
  }).length;

  animateStandingsReorder(() => {
    renderStandingsView({
      competition: comp,
      table,
      officialPosById,
      view,
      zonePreset: state.zonePreset,
      clubFilter: state.clubFilter,
      showProbs: !isOfficialMode && state.showProbs,
      probs: state.probs,
      simCount,
      roundMatchesCount: roundMatches.length,
      activeRound: state.activeRound,
      simulatedRoundMatches,
      standingsMode: state.standingsMode,
      teamsById: state.teamsById,
      picks,
    });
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
  const picks = getActivePicks();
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
    clubPage: state.clubPage,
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

function renderTvTicker() {
  const el = document.getElementById("tv-ticker");
  if (!el) return;
  const show = Boolean(state.tvMode && ["1", "3"].includes(String(state.tvScene)));
  if (!show) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  const comp = getActiveCompetition();
  const picks = getActivePicks();
  const roundMatches = (comp?.matches || []).filter((m) => m.round === state.activeRound && m.home && m.away);
  if (!roundMatches.length) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  const items = roundMatches.map((m) => {
    const h = state.teamsById[m.home] || { id: m.home, name: m.home };
    const a = state.teamsById[m.away] || { id: m.away, name: m.away };
    const s = getMatchScore(m, picks);
    const hasScore = s.home !== "" && s.away !== "";
    const scoreTxt = hasScore ? `${s.home}×${s.away}` : "×";
    const status = m.status === "LIVE"
      ? `<span class="tv-tk-badge live">AO VIVO</span>`
      : m.status === "FINISHED"
        ? `<span class="tv-tk-badge">FINAL</span>`
        : "";
    return `<span class="tv-tk-item">${renderTeamLogo(h, "sm")}<strong>${esc(h.id)}</strong><span class="tv-tk-score">${esc(scoreTxt)}</span><strong>${esc(a.id)}</strong>${renderTeamLogo(a, "sm")}${status}</span>`;
  }).join("");
  el.innerHTML = `<div class="tv-tk-label">${esc(comp.name)} • R${esc(state.activeRound)}</div><div class="tv-tk-viewport"><div class="tv-tk-track">${items}${items}</div></div>`;
  el.hidden = false;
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
  renderTvTicker();
  broadcastLiveState();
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
  state.heroMatchId = null;
  state.userChangedRound = true;
  resetDraft();
  renderAll();
}

function getCompetitionStatsMeta(comp = getActiveCompetition()) {
  const id = comp?.id || state.activeCompetitionId;
  return state.compIndexMetaById[id] || comp || { id };
}

function syncActiveStatsFromCache(comp = getActiveCompetition()) {
  const id = comp?.id || state.activeCompetitionId;
  state.stats = state.statsByCompId[id] ?? null;
  state.statsMeta = state.statsMetaByCompId[id] || { source: "simulation-fallback", updatedAt: null };
}

let statsLoadSeq = 0;

async function refreshActiveCompStats({ force = false } = {}) {
  const comp = getActiveCompetition();
  if (!comp) return;
  const seq = ++statsLoadSeq;
  const targetMeta = getCompetitionStatsMeta(comp);
  const compId = comp.id;
  const prevStats = state.statsByCompId[compId] ?? null;
  updateStatsBadge({ loading: true });
  const statsResult = await loadStats({
    force,
    competitionId: compId,
    statsFile: targetMeta.statsFile || null,
    firestoreStatsDoc: targetMeta.firestoreStatsDoc || null,
  });
  if (statsResult.stats || !state.statsByCompId[compId]) {
    state.statsByCompId[compId] = statsResult.stats;
    state.statsMetaByCompId[compId] = {
      source: statsResult.source,
      updatedAt: statsResult.updatedAt,
      docPath: statsResult.docPath,
      statsFile: statsResult.statsFile,
    };
  }
  if (seq !== statsLoadSeq || state.activeCompetitionId !== compId) return;
  syncActiveStatsFromCache(comp);
  updateStatsBadge();
  if (state.stats !== prevStats) {
    state.probs = null;
    renderAll();
  }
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
  state.clubPage = 1;
  state.heroMatchId = null;
  state.probs = null;
  state.userChangedRound = false;
  syncActiveStatsFromCache(comp);
  resetDraft();
  persistStore(state.store, { silent: true });
  updateStatsBadge();
  renderAll();
  if (typeof fetch === "function") {
    refreshActiveCompStats({ force: false }).catch(() => {});
  }
}

function fillActiveRound(fn) {
  const comp = getActiveCompetition();
  const picks = getActivePicks();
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
  broadcastLiveState();
  showToast(`✓ Rodada ${state.activeRound} atualizada`);
}

function syncMonteCarloBtn({ loading = false } = {}) {
  const btn = document.getElementById("btn-monte-carlo");
  if (!btn) return;
  btn.classList.toggle("btn-primary", Boolean(state.showProbs));
  btn.classList.toggle("btn-surface", !state.showProbs);
  btn.setAttribute?.("aria-pressed", state.showProbs ? "true" : "false");
  btn.textContent = loading
    ? "⏳ Calculando..."
    : state.showProbs
      ? "📊 Probabilidades: ON"
      : "📊 Probabilidades";
}

function refreshMonteCarlo() {
  syncMonteCarloBtn({ loading: true });
  setTimeout(() => {
    const comp = getActiveCompetition();
    const picks = getActivePicks();
    const zones = getActiveZones(comp, state.zonePreset);
    state.probs = runMonteCarlo(comp, picks, 1000, zones, Math.random, { teamsById: state.teamsById, externalStats: state.stats });
    syncMonteCarloBtn();
    renderStandings();
    broadcastLiveState();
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

  const picks = getActivePicks();
  const current = picks[matchId] || { home: "", away: "" };
  const wasComplete = current.home !== "" && current.away !== "";
  const next = { home: current.home ?? "", away: current.away ?? "" };
  next[side] = rawVal;

  if (next.home === "" && next.away === "") delete picks[matchId];
  else picks[matchId] = next;

  const savedOk = persistStore(state.store);
  renderGroupSaveFooter();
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
  const isNowComplete = next.home !== "" && next.away !== "";
  if (
    !state.clubFilter &&
    cloudState.user &&
    groupState.activeGroup &&
    !wasComplete &&
    isNowComplete &&
    roundMatches.length > 0 &&
    filled === roundMatches.length &&
    groupState.dirty
  ) {
    setTimeout(() => {
      if (
        typeof window !== "undefined" &&
        window.confirm &&
        window.confirm(`🎉 Você preencheu todos os ${roundMatches.length} jogos da ${state.activeRound}ª rodada!\nDeseja salvar seus palpites no grupo agora?`)
      ) {
        saveActiveGroupPicks();
      }
    }, 80);
  }
  const labelEl = document.getElementById("round-progress-label");
  if (fillEl?.style) fillEl.style.width = `${pct}%`;
  if (labelEl) {
    labelEl.textContent = `${filled}/${roundMatches.length} (${pct}%)`;
    labelEl.classList.toggle("complete", roundMatches.length > 0 && filled === roundMatches.length);
  }
  renderUserBarAndRanking();
  renderDraftPanel();
  renderStandings();
  const scoreEvent = (next.home !== "" && next.away !== "")
    ? {
        homeId: match.home,
        awayId: match.away,
        homeScore: next.home,
        awayScore: next.away,
        note: `${state.activeRound}ª Rodada • ${getActiveUser().name}`,
        ts: Date.now(),
      }
    : null;
  if (scoreEvent && state.tvMode) showLowerThird(scoreEvent);
  broadcastLiveState(scoreEvent ? { scoreEvent } : {});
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
  const rawCur = input.value.trim();
  const parsedCur = rawCur === "" ? (delta > 0 ? -1 : 0) : Number(rawCur);
  const cur = Number.isFinite(parsedCur) ? parsedCur : 0;
  const nextVal = String(Math.max(0, Math.min(20, cur + delta)));
  input.value = nextVal;
  applyMatchPickUpdate(matchId, side, nextVal);
});

document.getElementById("btn-random").addEventListener("click", () => {
  pushUndoSnapshot();
  const comp = getActiveCompetition();
  const model = computeTeamRatings(comp, getActivePicks(), { teamsById: state.teamsById, externalStats: state.stats });
  fillActiveRound((m) => simulateMatchScore(m.home, m.away, model).map(String));
});
document.getElementById("btn-reset").addEventListener("click", () => {
  if (typeof window !== "undefined" && window.confirm && !window.confirm(`Limpar todos os palpites abertos da ${state.activeRound}ª rodada?`)) return;
  pushUndoSnapshot();
  fillActiveRound(() => ["", ""]);
});
document.getElementById("btn-undo").addEventListener("click", restoreUndoSnapshot);

document.getElementById("btn-sim-season").addEventListener("click", () => {
  pushUndoSnapshot();
  const comp = getActiveCompetition();
  const picks = getActivePicks();
  const model = computeTeamRatings(comp, picks, { teamsById: state.teamsById, externalStats: state.stats });
  let filled = 0;
  comp.matches.forEach((m) => {
    if (m.round !== state.activeRound || isMatchLocked(m) || !m.home || !m.away) return;
    const p = picks[m.id];
    if (p && p.home !== "" && p.away !== "") return;
    const [hg, ag] = simulateMatchScore(m.home, m.away, model);
    picks[m.id] = { home: String(hg), away: String(ag) };
    filled++;
  });
  state.probs = null;
  persistStore(state.store);
  renderAll();
  showToast(filled
    ? `🎲 ${filled} jogo(s) da ${state.activeRound}ª rodada completado(s)!`
    : `Todos os jogos abertos da ${state.activeRound}ª rodada já têm palpite.`);
});

document.getElementById("btn-monte-carlo").addEventListener("click", () => {
  state.showProbs = !state.showProbs;
  if (state.showProbs && state.standingsMode === "official") {
    state.standingsMode = "simulated";
    showToast("Alternado para tabela Simulada para exibir as probabilidades.");
  }
  syncMonteCarloBtn();
  if (state.showProbs) refreshMonteCarlo();
  else {
    renderStandings();
    broadcastLiveState();
  }
});

document.getElementById("btn-add-user").addEventListener("click", addUser);
document.getElementById("new-user-name").addEventListener("keydown", (e) => {
  if (e.key === "Enter") addUser();
});
document.getElementById("user-select").addEventListener("change", (e) => selectUser(e.target.value));
document.getElementById("btn-rename-user")?.addEventListener("click", () => {
  const user = getActiveUser();
  if (!user || typeof window === "undefined" || !window.prompt) return;
  const nextRaw = window.prompt("Novo nome do participante:", user.name);
  if (nextRaw == null) return;
  const nextName = nextRaw.trim().slice(0, 24);
  if (!nextName) return;
  const dup = state.store.users.some((u) => u.id !== user.id && u.name.toLowerCase() === nextName.toLowerCase());
  if (dup) {
    showToast("Já existe um participante com esse nome.", "warn");
    return;
  }
  user.name = nextName;
  persistStore(state.store);
  renderAll();
  showToast(`✏️ Renomeado para "${nextName}"`);
});

document.getElementById("btn-del-user").addEventListener("click", () => {
  if (state.store.users.length <= 1) return;
  const idx = state.store.users.findIndex((u) => u.id === state.store.activeUserId);
  if (idx === -1) return;
  const target = state.store.users[idx];
  if (typeof window !== "undefined" && window.confirm && !window.confirm(`Remover o participante "${target.name}" e todos os seus palpites?`)) return;
  pushUndoSnapshot();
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
  renderUserBarAndRanking();
  broadcastLiveState();
});

function updateStatsBadge({ loading = false } = {}) {
  const badge = document.getElementById("stats-source-badge");
  if (!badge) return;
  badge.hidden = Boolean(state.tvMode);
  const target = resolveStatsTarget(getCompetitionStatsMeta());
  const meta = getStatsBadgeMeta({
    source: state.statsMeta?.source,
    updatedAt: state.statsMeta?.updatedAt,
    loading,
    docPath: state.statsMeta?.docPath || target.docPath,
    statsFile: state.statsMeta?.statsFile || target.statsFile,
  });
  badge.className = `stats-badge ${meta.cls}`;
  badge.title = meta.title;
  const textEl = badge.querySelector(".stats-badge-text");
  if (textEl) {
    textEl.innerHTML = meta.detail
      ? `${esc(meta.label)} <span class="stats-badge-detail">• ${esc(meta.detail)}</span>`
      : esc(meta.label);
  }
}

let loadExternalSeq = 0;

async function loadExternalData({ forceStats = false } = {}) {
  if (typeof fetch !== "function") return;
  const seq = ++loadExternalSeq;
  const reloadBtn = document.getElementById("btnReload");
  if (reloadBtn) reloadBtn.disabled = true;
  updateStatsBadge({ loading: true });
  try {
    const ts = Date.now();
    const requestedCompId = state.activeCompetitionId;
    const activeTargetMeta = getCompetitionStatsMeta();
    const [teamsRes, idxRes, statsResult] = await Promise.all([
      fetch(`./data/teams.json?t=${ts}`, { cache: "no-store" }),
      fetch(`./data/competitions/index.json?t=${ts}`, { cache: "no-store" }),
      loadStats({
        force: forceStats,
        competitionId: requestedCompId,
        statsFile: activeTargetMeta.statsFile || null,
        firestoreStatsDoc: activeTargetMeta.firestoreStatsDoc || null,
      }),
    ]);
    if (seq !== loadExternalSeq) return;
    if (statsResult.stats || !state.statsByCompId[requestedCompId]) {
      state.statsByCompId[requestedCompId] = statsResult.stats;
      state.statsMetaByCompId[requestedCompId] = {
        source: statsResult.source,
        updatedAt: statsResult.updatedAt,
        docPath: statsResult.docPath,
        statsFile: statsResult.statsFile,
      };
      if (state.activeCompetitionId === requestedCompId) syncActiveStatsFromCache();
    }
    updateStatsBadge();
    if (!teamsRes.ok || !idxRes.ok) return;
    const teamsJson = await teamsRes.json();
    const indexJson = await idxRes.json();
    const nextMetaMap = {};
    const loadedComps = [];
    for (const entry of indexJson.competitions || []) {
      if (entry?.id) nextMetaMap[entry.id] = entry;
      const r = await fetch(`./${entry.file}?t=${ts}`, { cache: "no-store" });
      if (r.ok) loadedComps.push(await r.json());
    }
    if (seq !== loadExternalSeq) return;
    if (Array.isArray(teamsJson) && loadedComps.length) {
      state.compIndexMetaById = nextMetaMap;
      state.teamsById = Object.fromEntries(teamsJson.map((t) => [t.id, t]));
      state.competitions = loadedComps;
      const activeComp = getActiveCompetition();
      state.activeCompetitionId = activeComp.id;
      syncActiveStatsFromCache(activeComp);
      const rounds = getRounds();
      const preferred = getLatestCompletedRound(activeComp);
      if (!rounds.includes(state.activeRound) || (!state.userChangedRound && preferred != null)) {
        state.activeRound = preferred ?? rounds[rounds.length - 1];
      }
      renderAll();
    }
  } catch {
    // Mantém FALLBACK_TEAMS / FALLBACK_COMPETITIONS quando aberto via file://
    if (seq === loadExternalSeq) updateStatsBadge();
  } finally {
    if (reloadBtn && seq === loadExternalSeq) reloadBtn.disabled = false;
  }
}

document.getElementById("btnReload").addEventListener("click", () => loadExternalData({ forceStats: true }));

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
  const modeBtn = e.target.closest?.(".filter-pill[data-mode]");
  if (modeBtn) {
    state.standingsMode = modeBtn.dataset.mode === "official" ? "official" : "simulated";
    renderStandings();
    broadcastLiveState();
    return;
  }
  const viewBtn = e.target.closest?.(".filter-pill[data-view]");
  if (viewBtn) {
    state.standingsView = viewBtn.dataset.view || "all";
    renderStandings();
    broadcastLiveState();
    return;
  }
  const presetBtn = e.target.closest?.(".filter-pill[data-preset]");
  if (presetBtn) {
    state.zonePreset = presetBtn.dataset.preset;
    if (state.showProbs) refreshMonteCarlo();
    else {
      renderStandings();
      broadcastLiveState();
    }
  }
});

document.getElementById("standings-body").addEventListener("click", (e) => {
  const row = e.target.closest?.("tr[data-team-id]");
  if (!row) return;
  const tid = row.dataset.teamId;
  state.clubFilter = state.clubFilter === tid ? null : tid;
  state.clubPage = 1;
  renderStandings();
  renderRoundControls();
  renderMatches();
  broadcastLiveState();
});

document.getElementById("btn-clear-club").addEventListener("click", () => {
  state.clubFilter = null;
  state.clubPage = 1;
  renderStandings();
  renderRoundControls();
  renderMatches();
  broadcastLiveState();
});

document.getElementById("ranking-filters").addEventListener("click", (e) => {
  const btn = e.target.closest?.(".filter-pill[data-scope]");
  if (!btn) return;
  state.rankingScope = btn.dataset.scope || "all";
  renderUserBarAndRanking();
  broadcastLiveState();
});

document.getElementById("match-filters").addEventListener("click", (e) => {
  const btn = e.target.closest?.(".filter-pill[data-match-filter]");
  if (!btn) return;
  state.matchFilter = btn.dataset.matchFilter || "all";
  state.clubPage = 1;
  renderMatches();
  broadcastLiveState();
});

document.getElementById("club-pagination").addEventListener("click", (e) => {
  const btn = e.target.closest?.("[data-club-page]");
  if (!btn || btn.disabled) return;
  const nextPage = Number(btn.dataset.clubPage);
  if (!Number.isInteger(nextPage) || nextPage < 1) return;
  state.clubPage = nextPage;
  renderMatches();
  broadcastLiveState();
});

document.getElementById("ranking-tabs").addEventListener("click", (e) => {
  const btn = e.target.closest?.(".filter-pill[data-tab]");
  if (!btn) return;
  state.rankingTab = btn.dataset.tab || "table";
  renderUserBarAndRanking();
  if (state.rankingTab === "groups" && groupState.activeGroup && groupLbState.groupId !== groupState.activeGroup.id) {
    refreshGroupLeaderboard(groupState.activeGroup);
  }
  broadcastLiveState();
});

document.getElementById("h2h-panel").addEventListener("click", (e) => {
  const srcBtn = e.target.closest?.(".filter-pill[data-h2h-source]");
  if (!srcBtn) return;
  state.h2hSource = srcBtn.dataset.h2hSource === "group" ? "group" : "studio";
  state.h2hUserAId = null;
  state.h2hUserBId = null;
  if (state.h2hSource === "group" && groupState.activeGroup && groupLbState.groupId !== groupState.activeGroup.id) {
    refreshGroupLeaderboard(groupState.activeGroup);
    return;
  }
  renderUserBarAndRanking();
  broadcastLiveState();
});

document.getElementById("h2h-panel").addEventListener("change", (e) => {
  if (e.target.id === "h2h-user-a") state.h2hUserAId = e.target.value;
  else if (e.target.id === "h2h-user-b") state.h2hUserBId = e.target.value;
  else return;
  renderUserBarAndRanking();
  broadcastLiveState();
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

document.getElementById("btn-tv-mode").addEventListener("click", () => {
  state.tvBarOpen = !state.tvBarOpen;
  applyTvAttributes();
});
document.getElementById("tv-scene-buttons").addEventListener("click", (e) => {
  const btn = e.target.closest?.(".filter-pill[data-scene]");
  if (!btn) return;
  setTvScene(btn.dataset.scene);
});
document.getElementById("btn-tv-scale").addEventListener("click", () => {
  state.tvScale = state.tvScale === "lg" ? "normal" : "lg";
  applyTvAttributes();
  broadcastLiveState();
});
document.getElementById("btn-open-tv-tab").addEventListener("click", () => openTvWindow(""));
document.getElementById("btn-open-tv-preview").addEventListener("click", () => {
  state.tvMode = !state.tvMode;
  if (!state.tvMode) state.bgMode = "default";
  applyTvAttributes();
  renderAll();
});
document.getElementById("btn-exit-tv-preview")?.addEventListener("click", () => {
  state.tvMode = false;
  state.bgMode = "default";
  applyTvAttributes();
  renderAll();
});
document.getElementById("btn-menu-tv").addEventListener("click", () => openTvWindow(""));
document.getElementById("btn-menu-tv-transparent").addEventListener("click", () => openTvWindow("transparent"));
document.getElementById("btn-menu-tv-chroma").addEventListener("click", () => openTvWindow("chroma"));

if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("keydown", (e) => {
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || e.target?.isContentEditable) return;
    if (!state.tvMode && !state.tvBarOpen) return;
    if (["0", "1", "2", "3", "4", "5", "6"].includes(e.key)) {
      setTvScene(e.key);
    } else if (e.key === "ArrowLeft") {
      const rounds = getRounds();
      const idx = rounds.indexOf(state.activeRound);
      if (idx > 0) setActiveRound(rounds[idx - 1]);
    } else if (e.key === "ArrowRight") {
      const rounds = getRounds();
      const idx = rounds.indexOf(state.activeRound);
      if (idx < rounds.length - 1) setActiveRound(rounds[idx + 1]);
    } else if (e.key === "Escape" && state.tvMode) {
      state.tvMode = false;
      state.bgMode = "default";
      applyTvAttributes();
      renderAll();
    }
  });
}

document.getElementById("evolution-panel").addEventListener("click", (e) => {
  const btn = e.target.closest?.(".filter-pill[data-evo-mode]");
  if (!btn) return;
  state.evoMode = btn.dataset.evoMode || "position";
  renderUserBarAndRanking();
  broadcastLiveState();
});

document.getElementById("analytics-panel").addEventListener("click", (e) => {
  const heroBtn = e.target.closest?.("#btn-hero-radar");
  if (heroBtn) {
    state.radarHomeId = heroBtn.dataset.home;
    state.radarAwayId = heroBtn.dataset.away;
    renderUserBarAndRanking();
    broadcastLiveState();
    const radarCard = document.getElementById("analytics-radar-card");
    if (radarCard?.scrollIntoView) radarCard.scrollIntoView({ behavior: "smooth", block: "center" });
    showToast(`🎯 Radar: ${state.teamsById[state.radarHomeId]?.name || state.radarHomeId} × ${state.teamsById[state.radarAwayId]?.name || state.radarAwayId}`);
    return;
  }
  const btn = e.target.closest?.(".filter-pill[data-prob-mode]");
  if (!btn) return;
  state.probChartMode = btn.dataset.probMode || "title";
  renderUserBarAndRanking();
  broadcastLiveState();
});

document.getElementById("analytics-panel").addEventListener("change", (e) => {
  if (e.target.id === "hero-match-select") {
    const comp = getActiveCompetition();
    const picked = (comp?.matches || []).find((m) => m.id === e.target.value);
    if (!picked) return;
    state.heroMatchId = picked.id;
    state.radarHomeId = picked.home;
    state.radarAwayId = picked.away;
  } else if (e.target.id === "radar-home-select") {
    state.radarHomeId = e.target.value;
  } else if (e.target.id === "radar-away-select") {
    state.radarAwayId = e.target.value;
  } else {
    return;
  }
  renderUserBarAndRanking();
  broadcastLiveState();
});

const LEGAL_CONTENT = {
  terms: {
    title: "Termos de Uso — Chutão BAR FC",
    html: `
      <p><strong>1. Caráter recreativo e informativo:</strong> o Chutão BAR FC é um simulador esportivo e bolão recreativo voltado ao entretenimento e acompanhamento editorial do campeonato. <strong>Não há apostas, cobranças ou prêmios em dinheiro real.</strong></p>
      <p><strong>2. Exatidão dos dados:</strong> tabelas, datas e placares são obtidos de fontes públicas/terceiros e podem sofrer atrasos ou correções oficiais. Simulações e probabilidades (Poisson / Monte Carlo) são projeções estatísticas sem garantia de resultado real.</p>
      <p><strong>3. Simulações da audiência:</strong> visitantes podem simular placares livremente no próprio navegador; apenas a equipe autorizada altera os palpites oficiais exibidos na nuvem.</p>
      <p><strong>4. Uso aceitável:</strong> é proibido tentar burlar a autenticação, enviar tráfego automatizado abusivo ou modificar os dados oficiais sem autorização.</p>
    `,
  },
  privacy: {
    title: "Política de Privacidade (LGPD)",
    html: `
      <p>Em conformidade com a <strong>Lei Geral de Proteção de Dados (LGPD — Lei nº 13.709/2018)</strong>:</p>
      <ul>
        <li><strong>Audiência / visitantes:</strong> não exigimos login nem coletamos dados pessoais identificáveis. Preferências de tema e simulações pessoais ficam apenas no <code>localStorage</code> do seu navegador.</li>
        <li><strong>Equipe de produção (acesso administrativo):</strong> coletamos apenas <strong>e-mail verificado, nome de exibição e UID</strong> do Login Google (Firebase Auth), exclusivamente para validar permissão de edição.</li>
        <li><strong>Armazenamento e terceiros:</strong> os dados públicos do bolão e registros de autenticação ficam hospedados no <strong>Google Firebase</strong> (região São Paulo / infraestrutura Google Cloud), sob regras restritas de acesso. Não vendemos nem compartilhamos dados para marketing.</li>
        <li><strong>Direitos do titular:</strong> titulares da equipe podem solicitar confirmação, correção ou exclusão de seus dados de acesso a qualquer momento pelo canal oficial de contato do programa.</li>
      </ul>
    `,
  },
};

function openLegalDialog(kind) {
  const dlg = document.getElementById("legal-dialog");
  const titleEl = document.getElementById("legal-dialog-title");
  const bodyEl = document.getElementById("legal-dialog-body");
  const content = LEGAL_CONTENT[kind];
  if (!dlg || !titleEl || !bodyEl || !content) return;
  titleEl.textContent = content.title;
  bodyEl.innerHTML = content.html;
  if (typeof dlg.showModal === "function") dlg.showModal();
  else dlg.setAttribute("open", "");
}

document.getElementById("btn-open-terms")?.addEventListener("click", () => openLegalDialog("terms"));
document.getElementById("btn-open-privacy")?.addEventListener("click", () => openLegalDialog("privacy"));
document.getElementById("btn-close-legal")?.addEventListener("click", () => {
  const dlg = document.getElementById("legal-dialog");
  if (dlg?.close) dlg.close();
  else dlg?.removeAttribute("open");
});

document.getElementById("btn-back-to-cloud")?.addEventListener("click", () => {
  if (!cloudState.lastDoc) return;
  cloudState.localOverride = false;
  cloudState.overrideToastShown = false;
  applyCloudDoc(cloudState.lastDoc, { force: true });
  updateCloudUI();
  showToast("↩️ Dados oficiais da nuvem restaurados!");
});

const GROUPS_PREFS_KEY = "barfc_groups_v1";
function loadGroupPrefs() {
  try {
    if (typeof localStorage === "undefined") return { activeGroupId: null, recentGroups: [] };
    const raw = JSON.parse(localStorage.getItem(GROUPS_PREFS_KEY) || "null");
    if (!raw || typeof raw !== "object") return { activeGroupId: null, recentGroups: [] };
    return {
      activeGroupId: typeof raw.activeGroupId === "string" ? raw.activeGroupId : null,
      recentGroups: Array.isArray(raw.recentGroups) ? raw.recentGroups.filter((g) => g?.id && g?.name && g?.inviteCode).slice(0, 12) : [],
    };
  } catch {
    return { activeGroupId: null, recentGroups: [] };
  }
}
const savedGroupPrefs = loadGroupPrefs();
const groupState = {
  recentGroups: savedGroupPrefs.recentGroups,
  activeGroup: savedGroupPrefs.recentGroups.find((g) => g.id === savedGroupPrefs.activeGroupId) || null,
  myPicksByCompetition: {},
  pendingInviteCode: typeof location !== "undefined" ? getInviteCodeFromSearch(location.search) : "",
  pendingInviteGroup: null,
  loading: false,
  dirty: false,
  error: "",
  statusMsg: "",
};

function saveGroupPrefs() {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(GROUPS_PREFS_KEY, JSON.stringify({
      activeGroupId: groupState.activeGroup?.id || null,
      recentGroups: groupState.recentGroups.slice(0, 12),
    }));
  } catch {
    // Ignora armazenamento bloqueado
  }
}

function setActiveGroup(group) {
  const prevId = groupState.activeGroup?.id || null;
  groupState.activeGroup = group || null;
  groupState.dirty = false;
  if (group) {
    state.draft.enabled = false;
    state.rankingTab = "groups";
    state.h2hSource = "group";
    state.h2hUserAId = null;
    state.h2hUserBId = null;
  } else if (prevId) {
    if (state.rankingTab === "groups") state.rankingTab = "table";
    state.h2hSource = "studio";
    state.h2hUserAId = null;
    state.h2hUserBId = null;
  }
  if (!group || groupLbState.groupId !== group.id) {
    groupState.myPicksByCompetition = {};
    Object.assign(groupLbState, {
      groupId: null,
      rows: [],
      source: "empty",
      updatedAt: "",
      error: "",
      isAdmin: false,
      selectedMemberId: null,
      predictionsById: {},
      myGroupName: "",
    });
  }
  saveGroupPrefs();
  renderTvGroupSelect();
  updateCloudUI();
  renderUserBarAndRanking();
  renderDraftPanel();
  if (group && cloudState.user) {
    refreshGroupLeaderboard(group);
  }
}

function rememberGroup(group) {
  if (!group?.id) return;
  const entry = {
    id: group.id,
    name: String(group.name || group.id).slice(0, 48),
    inviteCode: String(group.inviteCode || group.id).toUpperCase().slice(0, 16),
    visibility: group.visibility === "public" ? "public" : "invite",
    hideOpenPicks: Boolean(group.hideOpenPicks),
    ownerId: typeof group.ownerId === "string" ? group.ownerId : "",
    scoringRules: group.scoringRules && typeof group.scoringRules === "object" ? group.scoringRules : null,
  };
  groupState.recentGroups = [entry, ...groupState.recentGroups.filter((g) => g.id !== entry.id)].slice(0, 12);
  setActiveGroup(entry);
}

function clearInviteQueryParam() {
  if (typeof location === "undefined" || typeof history === "undefined" || !history.replaceState) return;
  try {
    const u = new URL(location.href);
    u.searchParams.delete("grupo");
    u.searchParams.delete("group");
    history.replaceState(null, "", `${u.pathname}${u.search}${u.hash}`);
  } catch {
    // Ignora URL inválida (ex.: file://)
  }
}

function renderGroupsModal() {
  const bodyEl = document.getElementById("groups-dialog-body");
  if (!bodyEl) return;
  const cloudAvailable = typeof location !== "undefined" && (location.protocol === "https:" || location.protocol === "http:");
  bodyEl.innerHTML = renderGroupModalBody({
    user: cloudState.user,
    activeGroup: groupState.activeGroup,
    recentGroups: groupState.recentGroups,
    pendingInviteGroup: groupState.pendingInviteGroup,
    pendingInviteCode: groupState.pendingInviteCode,
    myGroupName: groupLbState.groupId === groupState.activeGroup?.id ? groupLbState.myGroupName : "",
    loading: groupState.loading,
    error: groupState.error,
    statusMsg: groupState.statusMsg,
    cloudAvailable,
  });
}

function openGroupsDialog() {
  const dlg = document.getElementById("groups-dialog");
  if (!dlg) return;
  renderGroupsModal();
  if (!dlg.open) {
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
  }
}

async function withGroupLoading(fn, { openModal = false, mapError = null } = {}) {
  groupState.error = "";
  groupState.statusMsg = "";
  groupState.loading = true;
  if (openModal) openGroupsDialog();
  else renderGroupsModal();
  try {
    await fn();
  } catch (err) {
    groupState.error = mapError ? mapError(err) : (err?.message || "Não foi possível concluir a operação.");
  } finally {
    groupState.loading = false;
    updateCloudUI();
    renderGroupsModal();
  }
}

async function saveActiveGroupPicks() {
  const g = groupState.activeGroup;
  if (!g) return;
  if (!cloudState.user) {
    openGroupsDialog();
    groupState.error = "Entre com Google para salvar seus palpites no grupo.";
    renderGroupsModal();
    return;
  }
  await withGroupLoading(async () => {
    const customName = groupLbState.groupId === g.id ? groupLbState.myGroupName : "";
    const lockedIds = new Set(
      (state.stats?.lockedMatchIds || []).concat(
        (getActiveCompetition()?.matches || []).filter((m) => isMatchLocked(m)).map((m) => m.id)
      )
    );
    await saveMemberPrediction(g.id, groupState.myPicksByCompetition || {}, customName, {
      competitionId: state.activeCompetitionId,
      lockedMatchIds: lockedIds,
    });
    groupLbState.predictionsById[cloudState.user.uid] = clonePlain(groupState.myPicksByCompetition || {});
    groupState.dirty = false;
    groupState.statusMsg = `Palpites salvos no grupo "${g.name}"!`;
    showToast(`☁️ Palpites salvos em ${g.name}!`);
    renderUserBarAndRanking();
  });
  if (groupState.error) showToast(groupState.error, "warn");
}

async function resolvePendingInvite(code, { openModal = false } = {}) {
  const clean = normalizeInviteCode(code);
  if (!clean) return;
  groupState.pendingInviteCode = clean;
  groupState.pendingInviteGroup = null;
  await withGroupLoading(
    async () => {
      groupState.pendingInviteGroup = await findGroupByCode(clean);
    },
    {
      openModal,
      mapError: (err) => (err?.code === "permission-denied"
        ? "Faça login com Google para acessar grupos por convite."
        : (err?.message || "Não foi possível buscar este grupo agora.")),
    }
  );
}

const groupLbState = {
  groupId: null,
  rows: [],
  source: "empty",
  updatedAt: "",
  loading: false,
  error: "",
  isAdmin: false,
  selectedMemberId: null,
  predictionsById: {},
  myGroupName: "",
};

function applyLbSnapshot(snap) {
  groupLbState.rows = Array.isArray(snap?.rows) ? snap.rows : [];
  groupLbState.updatedAt = snap?.updatedAt || "";
  groupLbState.source = snap ? "snapshot" : "empty";
}

function renderTvGroupSelect() {
  const sel = document.getElementById("tv-group-source");
  if (!sel) return;
  const opts = [`<option value="studio">🎙️ Apresentadores</option>`];
  groupState.recentGroups.forEach((g) => {
    opts.push(`<option value="${esc(g.id)}" ${state.tvGroupSource === g.id ? "selected" : ""}>👥 Top 10: ${esc(g.name)}</option>`);
  });
  sel.innerHTML = opts.join("");
}

async function refreshGroupLeaderboard(group = groupState.activeGroup, { preferSnapshot = false, force = false } = {}) {
  if (!group?.id) return;
  groupLbState.groupId = group.id;
  groupLbState.loading = true;
  groupLbState.error = "";
  renderUserBarAndRanking();
  const isLikelyOwner = Boolean(cloudState.user && group.ownerId && group.ownerId === cloudState.user.uid);
  const loadFallbackSnapshot = async () => {
    const snap = await fetchGroupLeaderboardSnapshot(group.id);
    applyLbSnapshot(snap);
    return Boolean(snap);
  };
  try {
    if (preferSnapshot || (group.hideOpenPicks && !cloudState.user)) {
      await loadFallbackSnapshot();
      groupLbState.isAdmin = isLikelyOwner || Boolean(cloudState.user && Array.isArray(group.adminIds) && group.adminIds.includes(cloudState.user.uid));
      return;
    }
    const members = await fetchGroupMembers(group.id, { force });
    const myMember = cloudState.user ? members.find((m) => m.id === cloudState.user.uid) : null;
    const isAdmin = isLikelyOwner || myMember?.role === "owner" || myMember?.role === "admin";
    groupLbState.isAdmin = isAdmin;
    groupLbState.myGroupName = myMember?.displayName || "";
    const preds = await fetchGroupPredictions(group.id, { onlySelf: Boolean(group.hideOpenPicks && !isAdmin), force });
    groupLbState.predictionsById = Object.fromEntries(preds.map((p) => [p.id, p.picksByCompetition || {}]));
    if (cloudState.user && groupState.activeGroup?.id === group.id && !groupState.dirty) {
      const mine = groupLbState.predictionsById[cloudState.user.uid];
      if (mine) {
        groupState.myPicksByCompetition = clonePlain(mine);
        renderMatches();
        renderStandings();
        renderGroupSaveFooter();
      }
    }
    if (preds.length || members.length) {
      groupLbState.rows = buildGroupLeaderboardRows({
        members,
        predictions: preds,
        competition: getActiveCompetition(),
        scoringRules: group.scoringRules || null,
      });
      groupLbState.source = "live";
      groupLbState.updatedAt = new Date().toISOString();
    } else {
      await loadFallbackSnapshot();
    }
  } catch (err) {
    try {
      if (await loadFallbackSnapshot()) return;
    } catch {
      // ignora fallback secundário
    }
    groupLbState.error = err?.code === "permission-denied"
      ? "Sem permissão para ler palpites individuais. Peça ao admin para consolidar o Top 10."
      : (err?.message || "Não foi possível carregar o ranking do grupo.");
  } finally {
    groupLbState.loading = false;
    renderUserBarAndRanking();
  }
}

const LB_REFRESH_COOLDOWN_MS = 15_000;
let lastLbRefreshMs = 0;

document.getElementById("group-leaderboard-panel")?.addEventListener("click", async (e) => {
  const row = e.target.closest?.("tr[data-member-id]");
  if (row && groupState.activeGroup) {
    const id = row.dataset.memberId;
    groupLbState.selectedMemberId = groupLbState.selectedMemberId === id ? null : id;
    renderUserBarAndRanking();
    return;
  }
  const btn = e.target.closest?.("button");
  if (!btn || !groupState.activeGroup) return;
  if (btn.id === "btn-group-lb-close-detail") {
    groupLbState.selectedMemberId = null;
    renderUserBarAndRanking();
    return;
  }
  if (btn.id === "btn-group-lb-refresh") {
    const now = Date.now();
    if (now - lastLbRefreshMs < LB_REFRESH_COOLDOWN_MS) {
      const waitSec = Math.ceil((LB_REFRESH_COOLDOWN_MS - (now - lastLbRefreshMs)) / 1000);
      showToast(`Aguarde ${waitSec}s para atualizar novamente.`, "warn");
      return;
    }
    lastLbRefreshMs = now;
    await refreshGroupLeaderboard(groupState.activeGroup, { force: true });
    return;
  }
  if (btn.id === "btn-group-lb-publish") {
    groupLbState.loading = true;
    groupLbState.error = "";
    renderUserBarAndRanking();
    try {
      const top10 = groupLbState.rows.slice(0, 10);
      const saved = await publishGroupLeaderboardSnapshot(groupState.activeGroup.id, top10);
      groupLbState.rows = saved.rows;
      groupLbState.updatedAt = saved.updatedAt;
      groupLbState.source = "snapshot";
      showToast("📌 Top 10 consolidado e publicado!");
    } catch (err) {
      groupLbState.error = err?.code === "permission-denied"
        ? "Apenas admins do grupo podem publicar o Top 10."
        : (err?.message || "Erro ao publicar o Top 10.");
    } finally {
      groupLbState.loading = false;
      renderUserBarAndRanking();
    }
  }
});

document.getElementById("tv-group-source")?.addEventListener("change", async (e) => {
  const val = e.target.value || "studio";
  state.tvGroupSource = val;
  if (val === "studio") {
    state.tvGroupSnapshot = null;
    if (state.tvScene === "3") state.rankingTab = "table";
    renderUserBarAndRanking();
    broadcastLiveState();
    return;
  }
  const g = groupState.recentGroups.find((item) => item.id === val);
  if (!g) return;
  try {
    const snap = await fetchGroupLeaderboardSnapshot(g.id);
    state.tvGroupSnapshot = { group: g, rows: Array.isArray(snap?.rows) ? snap.rows : [], updatedAt: snap?.updatedAt || "" };
    if (!state.tvGroupSnapshot.rows.length) {
      showToast("Grupo ainda sem Top 10 consolidado.", "warn");
    }
  } catch {
    state.tvGroupSnapshot = { group: g, rows: [], updatedAt: "" };
    showToast("Não foi possível carregar o Top 10 deste grupo.", "warn");
  }
  if (state.tvScene === "3") state.rankingTab = "groups";
  renderUserBarAndRanking();
  broadcastLiveState();
});

function switchOutOfGroupMode() {
  if (groupState.dirty && typeof window !== "undefined" && window.confirm) {
    if (!window.confirm("Você tem palpites não salvos neste grupo. Alternar de modo mesmo assim?")) return false;
  }
  setActiveGroup(null);
  return true;
}

document.getElementById("group-save-footer")?.addEventListener("click", async (e) => {
  if (e.target.closest?.("#btn-footer-save-group")) {
    await saveActiveGroupPicks();
  }
});

document.getElementById("active-mode-banner")?.addEventListener("click", async (e) => {
  const btn = e.target.closest?.("button");
  if (!btn) return;
  if (btn.id === "btn-mode-save-group") {
    await saveActiveGroupPicks();
  } else if (btn.id === "btn-mode-exit-group") {
    if (switchOutOfGroupMode()) {
      showToast("⇄ Bolão principal ativo (seus dados do grupo foram mantidos).");
    }
  } else if (btn.id === "btn-mode-open-groups") {
    if (groupState.recentGroups.length === 1) {
      setActiveGroup(groupState.recentGroups[0]);
      showToast(`👥 Grupo ${groupState.recentGroups[0].name} ativo.`);
    } else {
      groupState.error = "";
      groupState.statusMsg = "";
      openGroupsDialog();
    }
  }
});

document.getElementById("btn-menu-groups")?.addEventListener("click", () => {
  groupState.error = "";
  groupState.statusMsg = "";
  openGroupsDialog();
});
document.getElementById("btn-close-groups")?.addEventListener("click", () => {
  const dlg = document.getElementById("groups-dialog");
  if (dlg?.close) dlg.close();
  else dlg?.removeAttribute("open");
});

document.getElementById("groups-dialog-body")?.addEventListener("click", async (e) => {
  const btn = e.target.closest?.("button");
  if (!btn) return;
  groupState.error = "";
  groupState.statusMsg = "";

  if (btn.id === "btn-group-signin") {
    try {
      const rememberMe = Boolean(document.getElementById("check-group-remember")?.checked);
      const user = await signInProducer({ rememberMe });
      showToast(`👤 Conectado como ${user.displayName || "Participante"}`);
      groupState.statusMsg = rememberMe
        ? "Login realizado (sessão mantida neste dispositivo)."
        : "Login realizado (encerra ao fechar a aba).";
      if (groupState.pendingInviteCode && !groupState.pendingInviteGroup) {
        await resolvePendingInvite(groupState.pendingInviteCode);
        return;
      }
    } catch (err) {
      if (err?.code !== "auth/popup-closed-by-user") {
        groupState.error = "Não foi possível concluir o login Google.";
      }
    }
    renderGroupsModal();
    return;
  }

  if (btn.id === "btn-group-signout") {
    await signOutProducer();
    setActiveGroup(null);
    groupState.statusMsg = "Sessão encerrada.";
    renderGroupsModal();
    return;
  }

  if (btn.id === "btn-group-accept-invite") {
    const g = groupState.pendingInviteGroup;
    if (!g) return;
    const chosenName = (document.getElementById("input-group-join-name")?.value || "").trim();
    if (!chosenName && !cloudState.user?.displayName) {
      groupState.error = "Informe como você quer aparecer no ranking antes de entrar.";
      renderGroupsModal();
      return;
    }
    await withGroupLoading(async () => {
      const joined = await joinGroup(g.id, chosenName || cloudState.user?.displayName || "");
      rememberGroup(g);
      groupLbState.myGroupName = joined.displayName || chosenName || cloudState.user?.displayName || "";
      groupState.pendingInviteGroup = null;
      groupState.pendingInviteCode = "";
      clearInviteQueryParam();
      groupState.statusMsg = `🎉 Bem-vindo(a) ao grupo "${g.name}", ${groupLbState.myGroupName}!`;
      showToast(`🎉 Bem-vindo(a) a ${g.name}!`);
    });
    return;
  }

  if (btn.id === "btn-group-dismiss-invite") {
    groupState.pendingInviteGroup = null;
    groupState.pendingInviteCode = "";
    clearInviteQueryParam();
    renderGroupsModal();
    return;
  }

  if (btn.id === "btn-group-deactivate") {
    if (switchOutOfGroupMode()) {
      groupState.statusMsg = "Bolão principal ativo (seus dados do grupo foram mantidos).";
      renderGroupsModal();
    }
    return;
  }

  if (btn.id === "btn-group-copy-invite") {
    const code = btn.dataset.code || groupState.activeGroup?.inviteCode || "";
    const url = buildGroupInviteUrl(typeof location !== "undefined" ? location.href : "", code);
    await copyTextWithFeedback(url, "🔗 Link de convite copiado!", "Copie o link de convite do grupo:");
    return;
  }

  if (btn.id === "btn-group-save-picks") {
    await saveActiveGroupPicks();
    return;
  }

  if (btn.dataset.groupActivate) {
    const found = groupState.recentGroups.find((g) => g.id === btn.dataset.groupActivate);
    if (found) {
      setActiveGroup(found);
      groupState.statusMsg = `Grupo "${found.name}" ativado.`;
      renderGroupsModal();
    }
    return;
  }

  if (btn.dataset.groupRemove) {
    const id = btn.dataset.groupRemove;
    const target = groupState.recentGroups.find((g) => g.id === id);
    if (typeof window !== "undefined" && window.confirm) {
      const msg = `Remover "${target?.name || "este grupo"}" da sua lista? Se você tiver palpites não salvos na nuvem, eles serão perdidos.`;
      if (!window.confirm(msg)) return;
    }
    groupState.recentGroups = groupState.recentGroups.filter((g) => g.id !== id);
    if (state.tvGroupSource === id) {
      state.tvGroupSource = "studio";
      state.tvGroupSnapshot = null;
    }
    setActiveGroup(groupState.activeGroup?.id === id ? null : groupState.activeGroup);
    renderGroupsModal();
  }
});

document.getElementById("groups-dialog-body")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  groupState.error = "";
  groupState.statusMsg = "";

  if (e.target.id === "form-group-rename-self") {
    const g = groupState.activeGroup;
    if (!g) return;
    const nextName = (document.getElementById("input-group-display-name")?.value || "").trim();
    await withGroupLoading(async () => {
      const savedName = await updateOwnGroupDisplayName(g.id, nextName);
      groupLbState.myGroupName = savedName;
      if (cloudState.user && groupLbState.groupId === g.id) {
        const row = groupLbState.rows.find((r) => r.id === cloudState.user.uid);
        if (row) row.name = savedName;
      }
      groupState.statusMsg = `Seu nome no grupo foi atualizado para "${savedName}".`;
      showToast(`✏️ Nome atualizado para "${savedName}"!`);
      renderUserBarAndRanking();
    });
    return;
  }

  if (e.target.id === "form-group-join") {
    const code = normalizeInviteCode(document.getElementById("input-group-code")?.value || "");
    if (code.length < 4) {
      groupState.error = "Informe um código com pelo menos 4 caracteres.";
      renderGroupsModal();
      return;
    }
    await resolvePendingInvite(code);
    return;
  }

  if (e.target.id === "form-group-create") {
    const name = (document.getElementById("input-group-name")?.value || "").trim();
    const inviteCode = document.getElementById("input-group-custom-code")?.value || "";
    const visibility = document.getElementById("select-group-visibility")?.value || "invite";
    const hideOpenPicks = Boolean(document.getElementById("check-group-hide-picks")?.checked);
    await withGroupLoading(
      async () => {
        const created = await createGroup({
          name,
          inviteCode,
          visibility,
          competitionIds: [state.activeCompetitionId],
          hideOpenPicks,
        });
        rememberGroup(created);
        groupState.pendingInviteCode = "";
        groupState.pendingInviteGroup = null;
        groupState.statusMsg = `Grupo "${created.name}" criado! Código: ${created.inviteCode}`;
        showToast(`🎉 Grupo ${created.name} criado!`);
      },
      {
        mapError: (err) => (err?.code === "permission-denied"
          ? "Não foi possível criar (código já em uso ou sem permissão)."
          : (err?.message || "Erro ao criar grupo.")),
      }
    );
  }
});

document.getElementById("btn-menu-auth")?.addEventListener("click", async () => {
  try {
    if (cloudState.user) {
      await signOutProducer();
      setActiveGroup(null);
      showToast("Sessão encerrada.");
    } else {
      const user = await signInProducer();
      showToast(`🔓 Conectado como ${user.displayName || "Produção"}`);
    }
  } catch (err) {
    if (err?.code !== "auth/popup-closed-by-user") {
      showToast("Não foi possível concluir o login Google.", "warn");
    }
  }
});

if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("error", (e) => {
    const img = e.target;
    if (img?.tagName === "IMG" && img.classList?.contains("team-logo-img")) {
      img.hidden = true;
      if (img.nextElementSibling) img.nextElementSibling.hidden = false;
    }
  }, true);
}

const IS_DEBUG_MODE = (() => {
  try {
    if (typeof location === "undefined") return false;
    return location.hostname === "localhost"
      || location.hostname === "127.0.0.1"
      || new URLSearchParams(location.search).get("debug") === "1";
  } catch {
    return false;
  }
})();

function debugLog(...args) {
  if (IS_DEBUG_MODE && typeof console !== "undefined") console.warn("[BAR FC]", ...args);
}

if (typeof window !== "undefined") {
  window.addEventListener("error", (e) => {
    debugLog("Erro capturado:", e.message || e.error);
  });
  window.addEventListener("unhandledrejection", (e) => {
    debugLog("Promise rejeitada:", e.reason);
  });
  window.addEventListener("pagehide", () => {
    cancelPendingPublish();
    clearTimeout(lowerThirdTimer);
    clearTimeout(lowerThirdHideTimer);
    try { liveChannel?.close?.(); } catch { /* noop */ }
  }, { once: true });
}

if (state.restoredFromLink) {
  document.getElementById("ranking-meta").textContent = "✅ Palpites restaurados pelo link e salvos neste navegador";
  showToast("✅ Palpites restaurados pelo link!");
}

applyTvAttributes();
renderTvGroupSelect();
updateUndoButton();
updateCloudUI();
renderAll();
loadExternalData();
if (state.tvMode && liveChannel) {
  liveChannel.postMessage({ type: "barfc-live-request" });
} else if (!state.tvMode) {
  initCloudSync({
    onStatusChange: (status) => {
      cloudState.status = status;
      updateCloudUI();
    },
    onAuthChange: (user) => {
      cloudState.user = user;
      if (user) cloudState.localOverride = false;
      updateCloudUI();
      renderUserBarAndRanking();
      if (user && groupState.activeGroup && groupLbState.groupId !== groupState.activeGroup.id) {
        refreshGroupLeaderboard(groupState.activeGroup);
      }
      if (document.getElementById("groups-dialog")?.open) renderGroupsModal();
    },
    onRemoteDoc: (docData) => {
      cloudState.lastDoc = docData;
      applyCloudDoc(docData);
      updateCloudUI();
    },
  }).then((res) => {
    if (res?.unsubscribe && typeof window !== "undefined") {
      window.addEventListener("pagehide", () => res.unsubscribe(), { once: true });
    }
  });
  if (groupState.pendingInviteCode) {
    resolvePendingInvite(groupState.pendingInviteCode, { openModal: true });
  }
}

// Spotlight sutil nos cards (.hero-duel, .highlight-card, .ko-tie-card) — 1 listener delegado, só desktop hover.
if (
  typeof document !== "undefined" &&
  typeof window !== "undefined" &&
  window.matchMedia?.("(hover: hover) and (prefers-reduced-motion: no-preference)").matches
) {
  let spotRaf = 0;
  document.addEventListener("pointermove", (e) => {
    if (state.tvMode) return;
    const card = e.target?.closest?.(".hero-duel, .highlight-card, .ko-tie-card");
    if (!card) return;
    const { clientX, clientY } = e;
    if (spotRaf) return;
    spotRaf = requestAnimationFrame(() => {
      spotRaf = 0;
      const rect = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${clientX - rect.left}px`);
      card.style.setProperty("--my", `${clientY - rect.top}px`);
    });
  }, { passive: true });
}
