import assert from "node:assert/strict";
import fs from "node:fs";
import {
  computeStandings,
  isMatchLocked,
  zoneClass,
  getActiveZones,
} from "./src/domain/league.js";
import { resolveTieWinner, buildKnockoutTies } from "./src/domain/knockout.js";
import {
  computeTeamRatings,
  simulateMatchScore,
  runMonteCarlo,
} from "./src/domain/simulation.js";
import {
  evaluatePick,
  computeUserScoreboard,
  computeGlobalScoreboard,
  computeRankingDeltas,
  computeRoundHighlights,
  computeUserFormAndBadges,
  computeEvolutionSeries,
  computeHeadToHead,
  formatWhatsappSummary,
  getRotatedTurnOrder,
  findDuplicatePicks,
} from "./src/domain/scoring.js";
import {
  STORAGE_KEY,
  LEGACY_STORAGE_KEY,
  loadStore,
  saveStore,
  normalizeFullStore,
  encodeStoreToHash,
  decodeStoreFromHash,
  encodeStoreToHashAsync,
  decodeStoreFromHashAsync,
  mergeStores,
  toBase64Url,
} from "./src/domain/storage.js";
import { renderTeamLogo } from "./src/components/team-logo.js";
import { runViewTransition, animateStandingsReorder } from "./src/animations/broadcast-motion.js";
import { esc, resolveBroadcastClubColor } from "./src/domain/utils.js";
import {
  computeBolaoPositionSeries,
  computeClubRadarMetrics,
  computeTopProbBars,
} from "./src/charts/chart-data.js";
import { renderEvolutionSmartView } from "./src/charts/bump-chart.js";
import { isCloudConfigured } from "./src/services/cloud-sync.js";
import {
  normalizeInviteCode,
  generateInviteCode,
  isValidInviteCode,
  mergePreservingLockedPicks,
} from "./src/services/groups-service.js";
import {
  getInviteCodeFromSearch,
  buildGroupInviteUrl,
  renderGroupModalBody,
} from "./src/components/group-modal.js";
import {
  buildGroupLeaderboardRows,
  renderGroupLeaderboardView,
} from "./src/components/group-leaderboard-view.js";
import {
  computeDerivedStats,
  computeLockedMatchIds,
  buildStatsPayload,
  h2hKey,
} from "./scripts/sync-stats.mjs";
import {
  normalizeFootballData,
  normalizeApiFootball,
  normalizeEspnScoreboard,
  applyEspnPatchToCompetition,
  crossCheckScores,
  applySyncToCompetition,
  validateDataset,
  hasCompetitionChanges,
  getCompletedRounds,
  getNewlyCompletedRounds,
  syncFallbackInHtml,
} from "./scripts/sync-brasileirao.mjs";

const html = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
const teams = JSON.parse(fs.readFileSync(new URL("./data/teams.json", import.meta.url), "utf8"));
const teamsById = Object.fromEntries(teams.map((t) => [t.id, t]));
const compIndex = JSON.parse(fs.readFileSync(new URL("./data/competitions/index.json", import.meta.url), "utf8"));
const comp = JSON.parse(fs.readFileSync(new URL(`./${compIndex.competitions[0].file}`, import.meta.url), "utf8"));

assert.ok(html.includes("FALLBACK_COMPETITIONS") && html.includes("FALLBACK_TEAMS"));
assert.ok(html.includes("knockout-panel") && html.includes("baianao-2027"), "HTML deve incluir painel de mata-mata e Baianão 2027");
assert.equal((html.match(/data:image\/png;base64,/g) || []).length, 1, "Logo BAR FC embutida deve aparecer apenas 1 vez no HTML");

// 1) Catálogo de clubes + competições oficiais 2027
assert.ok(teams.length >= 20, "Catálogo deve manter os 20 clubes da Série A e aceitar estaduais");
assert.equal(new Set(teams.map((t) => t.id)).size, teams.length, "IDs de clubes devem ser únicos");
assert.equal(comp.id, "brasileirao-serie-a-2027");
assert.equal(comp.season, 2027);
assert.equal(comp.type, "league");
assert.equal(comp.teamIds.length, 20);
assert.equal(comp.matches.length, 380);
assert.equal(new Set(comp.matches.map((m) => m.id)).size, 380);
const baianaoEntry = compIndex.competitions.find((c) => c.id === "baianao-2027");
if (baianaoEntry) {
  const baianao = JSON.parse(fs.readFileSync(new URL(`./${baianaoEntry.file}`, import.meta.url), "utf8"));
  assert.equal(baianao.type, "league_knockout");
  assert.equal(baianao.teamIds.length, 10);
  assert.equal(baianao.matches.length, 45);
  assert.equal(new Set(baianao.matches.map((m) => m.id)).size, 45);
  assert.equal(baianao.rules.relegationStart, 9);
  for (const tid of baianao.teamIds) assert.ok(teamsById[tid], `Clube ausente em teams.json: ${tid}`);
  for (let r = 1; r <= 9; r++) {
    const rm = baianao.matches.filter((m) => m.round === r);
    assert.equal(rm.length, 5);
    assert.equal(new Set(rm.flatMap((m) => [m.home, m.away])).size, 10);
  }
}
for (const m of comp.matches) {
  assert.equal(m.competitionId, comp.id);
  assert.equal(m.stageId, "regular");
  assert.ok(m.score?.regular);
}
for (let r = 1; r <= 38; r++) {
  const rm = comp.matches.filter((m) => m.round === r);
  assert.equal(rm.length, 10);
  assert.equal(new Set(rm.flatMap((m) => [m.home, m.away])).size, 20);
}

// 2) Escudos locais em assets/escudos/ + componente renderTeamLogo
for (const t of teams) {
  assert.ok(t.logo.startsWith("assets/escudos/"));
  assert.ok(fs.existsSync(new URL(`./${t.logo}`, import.meta.url)), `Ausente: ${t.logo}`);
  assert.ok(/^#[0-9a-fA-F]{6}$/.test(t.color));
}
assert.ok(renderTeamLogo(teams[0], "sm").includes("width:20px;height:20px"));
assert.ok(renderTeamLogo(teams[0], "md").includes("width:28px;height:28px"));
assert.ok(renderTeamLogo(teams[0], "lg").includes("width:34px;height:34px"));
assert.ok(renderTeamLogo(teams[0], 40).includes("width:40px;height:40px"));
assert.ok(!renderTeamLogo({ id: "XYZ", name: "Teste" }, "md").includes("<img"));

// 3) Baseline & simulação 2027
const base = computeStandings(comp, {}, "all", { teamsById });
assert.equal(base.countedMatches, 0);
assert.equal(base.table[0].pts, 0);

const flaMatch = comp.matches.find((m) => m.round === 1 && m.home === "VNO" && m.away === "FLA");
const palMatch = comp.matches.find((m) => m.round === 1 && m.home === "PAL" && m.away === "FOR");
const simRes = computeStandings(comp, {
  [flaMatch.id]: { home: "0", away: "3" },
  [palMatch.id]: { home: "2", away: "0" },
}, "all", { teamsById });
assert.equal(simRes.table[0].id, "FLA");
assert.equal(simRes.table[1].id, "PAL");
assert.equal(simRes.table.find((t) => t.id === "VNO").sg, -3);

// 4) Confronto direto (2 clubes), filtros Turno/Returno/Casa/Fora, Últimos 5 e presets G-6/G-7/G-8
const h2hComp = {
  id: "mini-league",
  type: "league",
  teamIds: ["AAA", "BBB", "CCC", "DDD"],
  rules: { pointsWin: 3, pointsDraw: 1, tieBreakers: ["pts", "wins", "gd", "gf", "h2h"], turnSplitRound: 19 },
  matches: [
    { id: "1-AAA-BBB", competitionId: "mini-league", stageId: "regular", round: 1, home: "AAA", away: "BBB", status: "FINISHED", score: { regular: { home: 0, away: 1 } } },
    { id: "2-AAA-CCC", competitionId: "mini-league", stageId: "regular", round: 2, home: "AAA", away: "CCC", status: "FINISHED", score: { regular: { home: 1, away: 0 } } },
    { id: "20-BBB-DDD", competitionId: "mini-league", stageId: "regular", round: 20, home: "BBB", away: "DDD", status: "FINISHED", score: { regular: { home: 0, away: 1 } } },
    { id: "21-CCC-DDD", competitionId: "mini-league", stageId: "regular", round: 21, home: "CCC", away: "DDD", status: "FINISHED", score: { regular: { home: 2, away: 0 } } },
  ],
};
const h2hRes = computeStandings(h2hComp, {}, "all");
assert.deepEqual(h2hRes.table.map((t) => t.id), ["CCC", "BBB", "AAA", "DDD"]);
assert.equal(computeStandings(h2hComp, {}, "turno1").countedMatches, 2);
assert.equal(computeStandings(h2hComp, {}, "turno2").countedMatches, 2);
assert.equal(computeStandings(h2hComp, {}, "home").table.find((t) => t.id === "AAA").j, 2);
assert.equal(computeStandings(h2hComp, {}, "away").table.find((t) => t.id === "DDD").j, 2);
assert.deepEqual(h2hRes.table.find((t) => t.id === "AAA").form, ["D", "V"]);
assert.equal(zoneClass(5, getActiveZones(comp, "G-7")), "zone-lib");
assert.equal(zoneClass(14, getActiveZones(comp, "G-8")), "zone-sula");

// 5) Mata-mata genérico (agregado ida/volta + prorrogação + pênaltis)
const koMatches = [
  { id: "sf-1", competitionId: "copa-2027", stageId: "sf", tieId: "tie-1", leg: 1, home: "FLA", away: "PAL", status: "FINISHED", score: { regular: { home: 2, away: 1 }, extraTime: null, penalties: null } },
  { id: "sf-2", competitionId: "copa-2027", stageId: "sf", tieId: "tie-1", leg: 2, home: "PAL", away: "FLA", status: "FINISHED", score: { regular: { home: 1, away: 0 }, extraTime: { home: 1, away: 1 }, penalties: { home: 4, away: 5 } } },
];
const tie = resolveTieWinner(koMatches);
assert.equal(tie.winner, "FLA");
assert.equal(tie.decidedBy, "penalties");
assert.equal(buildKnockoutTies(koMatches, "sf").length, 1);

// 6) Scoring engine multi-competição (ranking por rodada, por campeonato e GLOBAL com multiplicador!)
const copaComp = {
  id: "copa-brasil-2027",
  season: 2027,
  type: "knockout",
  rules: { scoring: { cravada: 3, vencedor: 1, isolada: 0 }, scoringMultiplierByStage: { final: 2 } },
  matches: [
    { id: "f1", competitionId: "copa-brasil-2027", stageId: "final", round: 1, home: "FLA", away: "PAL", status: "FINISHED", score: { regular: { home: 2, away: 1 } } },
  ],
};
const miniLeagueScoring = {
  id: "liga-2027",
  season: 2027,
  type: "league",
  rules: { scoring: { cravada: 3, vencedor: 1, isolada: 0 }, scoringMultiplierByStage: { regular: 1 } },
  matches: [
    { id: "m1", competitionId: "liga-2027", stageId: "regular", round: 1, home: "FLA", away: "PAL", status: "FINISHED", score: { regular: { home: 1, away: 0 } } },
    { id: "m2", competitionId: "liga-2027", stageId: "regular", round: 2, home: "PAL", away: "FLA", status: "FINISHED", score: { regular: { home: 1, away: 1 } } },
  ],
};
const multiUsers = [
  {
    id: "u_yan",
    name: "Yan",
    picksByCompetition: {
      "liga-2027": { m1: { home: "1", away: "0" }, m2: { home: "2", away: "0" } }, // 3 + 0 = 3
      "copa-brasil-2027": { f1: { home: "2", away: "1" } }, // cravada 3 * 2 = 6
    },
  },
  {
    id: "u_erick",
    name: "Erick",
    picksByCompetition: {
      "liga-2027": { m1: { home: "2", away: "0" }, m2: { home: "0", away: "0" } }, // 1 + 1 = 2
      "copa-brasil-2027": { f1: { home: "3", away: "0" } }, // vencedor 1 * 2 = 2
    },
  },
];
assert.equal(evaluatePick({ home: "2", away: "1" }, copaComp.matches[0], copaComp.rules.scoring, 2).points, 6);
assert.equal(computeUserScoreboard(multiUsers, miniLeagueScoring, 2)[0].name, "Erick");
const globalBoard = computeGlobalScoreboard(multiUsers, [miniLeagueScoring, copaComp]);
assert.equal(globalBoard[0].name, "Yan");
assert.equal(globalBoard[0].pts, 9);
assert.equal(globalBoard[0].byCompetition["copa-brasil-2027"], 6);
assert.equal(globalBoard[1].pts, 4);

// 7) Storage v2 + migração automática v1→v2 + links #bolao= (v1 legado e v2) + #bolaoz=
const mem = new Map();
const storageStub = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
mem.set(LEGACY_STORAGE_KEY, JSON.stringify({
  activeUserId: "u_yan",
  users: [{ id: "u_yan", name: "Yan", picksBySeason: { "2027": { "1-FLU-MIR": { home: "2", away: "1" } } } }],
}));
const migrated = loadStore(storageStub);
assert.equal(migrated.version, 2);
assert.equal(migrated.users[0].picksByCompetition["brasileirao-serie-a-2027"]["1-FLU-MIR"].home, "2");
assert.ok(mem.has(STORAGE_KEY));

let fb = 0;
assert.equal(saveStore(migrated, { silent: true, storage: storageStub, onFeedback: () => fb++ }), true);
assert.equal(fb, 0);
assert.equal(saveStore(migrated, { storage: storageStub, onFeedback: () => fb++ }), true);
assert.equal(fb, 1);

const legacyHash = `#bolao=${toBase64Url(JSON.stringify({ v: 1, a: "u1", u: [{ i: "u1", n: "João", p: { "2027": { "1-FLU-MIR": ["3", "0"] } } }] }))}`;
assert.equal(decodeStoreFromHash(legacyHash).users[0].picksByCompetition["brasileirao-serie-a-2027"]["1-FLU-MIR"].home, "3");

const bigPicks = Object.fromEntries(comp.matches.slice(0, 80).map((m) => [m.id, { home: "2", away: "1" }]));
const bigStore = { version: 2, activeUserId: "u1", activeCompetitionId: comp.id, users: [{ id: "u1", name: "Yan", picksByCompetition: { [comp.id]: bigPicks } }] };
const plainHash = encodeStoreToHash(bigStore);
const zippedHash = await encodeStoreToHashAsync(bigStore);
assert.ok(zippedHash.startsWith("#bolaoz=") && zippedHash.length < plainHash.length);
assert.equal((await decodeStoreFromHashAsync(zippedHash)).users[0].picksByCompetition[comp.id]["1-FLU-MIR"].home, "2");
assert.equal(await decodeStoreFromHashAsync("#bolaoz=invalido!!!"), null);
assert.equal(normalizeFullStore({ users: [] }), null);
assert.equal(mergeStores({ version: 2, activeUserId: "u1", users: [{ id: "u1", name: "P1", picksByCompetition: {} }] }, migrated).users[0].name, "Yan");

// 8) Modo Rodízio (duplicidade por ID e rotação)
const trio = [
  { id: "u1", name: "Yan", picksByCompetition: { [comp.id]: { "1-FLU-MIR": { home: "2", away: "0" } } } },
  { id: "u2", name: "Erick", picksByCompetition: { [comp.id]: { "1-FLU-MIR": { home: "1", away: "1" } } } },
  { id: "u3", name: "João", picksByCompetition: {} },
];
assert.deepEqual(getRotatedTurnOrder(trio, 1).map((u) => u.name), ["Erick", "João", "Yan"]);
assert.deepEqual(findDuplicatePicks(trio, comp.id, "1-FLU-MIR", "2", "0", "u3").map((u) => u.name), ["Yan"]);
assert.deepEqual(findDuplicatePicks(
  [
    { id: "a1", name: "João", picksByCompetition: { [comp.id]: { "1-FLU-MIR": { home: "2", away: "1" } } } },
    { id: "a2", name: "João", picksByCompetition: { [comp.id]: { "1-FLU-MIR": { home: "0", away: "0" } } } },
  ],
  comp.id, "1-FLU-MIR", "2", "1", "a3"
).map((u) => u.id), ["a1"]);

// 9) Trava automática por horário + C/R matemático
const kickoff = Date.parse("2027-01-27T21:30:00-03:00");
assert.equal(isMatchLocked({ id: "x", status: "SCHEDULED", date: "2027-01-27T21:30:00-03:00" }, kickoff - 1000), false);
assert.equal(isMatchLocked({ id: "x", status: "SCHEDULED", date: "2027-01-27T21:30:00-03:00" }, kickoff), true);

const mathBase = {};
const mathIds = Array.from({ length: 20 }, (_, i) => {
  const id = `T${i + 1}`;
  mathBase[id] = { j: 37, v: i === 0 ? 30 : i === 19 ? 2 : 15, e: 5, d: i === 0 ? 2 : i === 19 ? 30 : 17, gp: 40, gc: 40 };
  return id;
});
const mathComp = {
  id: "math-2027",
  type: "league",
  teamIds: mathIds,
  baseStats: mathBase,
  rules: { pointsWin: 3, pointsDraw: 1, tieBreakers: ["pts", "wins", "gd", "gf", "h2h"], relegationStart: 17 },
  matches: [{ id: "38-T1-T20", competitionId: "math-2027", stageId: "regular", round: 38, home: "T1", away: "T20", status: "SCHEDULED", score: { regular: { home: null, away: null } } }],
};
const mathRes = computeStandings(mathComp, {}, "all");
assert.equal(mathRes.table.find((t) => t.id === "T1").tag, "C");
assert.equal(mathRes.table.find((t) => t.id === "T20").tag, "R");

// 10) Sync adapter v2 + validações
assert.equal(normalizeFootballData({ matches: [] }, 2027), null);
const fd = normalizeFootballData({
  matches: [{ id: 999, matchday: 1, status: "TIMED", homeTeam: { id: 1, tla: "BRA", shortName: "RB Bragantino" }, awayTeam: { id: 2, tla: "SPA", shortName: "São Paulo" }, score: { fullTime: { home: null, away: null } } }],
}, 2027);
assert.equal(fd.matches[0].id, "1-RBB-SAO");
const af = normalizeApiFootball({
  response: [{ fixture: { id: 77, date: null, status: { short: "PST" }, venue: {} }, league: { round: "Regular Season - 1" }, teams: { home: { id: 1, name: "Fluminense" }, away: { id: 2, name: "Mirassol" } }, goals: { home: null, away: null } }],
}, 2027);
assert.equal(af.matches[0].status, "POSTPONED");
const fixtureComp = {
  ...comp,
  matches: [{ id: "1-FLU-MIR", stageId: "regular", dateLabel: "27/01 ou 28/01", venue: "" }],
};
const applied = applySyncToCompetition(fixtureComp, af);
assert.equal(applied.matches[0].dateLabel, "27/01 ou 28/01");
assert.equal(applied.matches[0].competitionId, comp.id);
const brTeams = teams.filter((t) => comp.teamIds.includes(t.id));
assert.equal(validateDataset({ season: 2027, teams: brTeams, matches: comp.matches }, comp, 2027), true);
assert.throws(() => validateDataset({ season: 2026, teams: brTeams, matches: comp.matches }, comp, 2027), /Temporada divergente/);
assert.throws(() => validateDataset({ season: 2026, teams: brTeams, matches: comp.matches }, comp, 2026), /Temporada divergente do arquivo atual/);
assert.throws(() => validateDataset({ season: 2027, teams: [...brTeams.slice(0, 19), { id: "BOT", name: "Botafogo" }], matches: comp.matches }, comp, 2027), /Clubes divergentes/);
assert.throws(() => validateDataset({ season: 2027, teams: brTeams.slice(0, 18), matches: comp.matches }, comp, 2027), /Quantidade de clubes/);
assert.throws(() => validateDataset({ season: 2027, teams: brTeams, matches: comp.matches.slice(0, 10) }, comp, 2027), /Resposta parcial/);
assert.equal(hasCompetitionChanges(comp, { ...comp, updatedAt: "2099-01-01T00:00:00Z" }), false);
assert.equal(hasCompetitionChanges(comp, { ...comp, currentRound: 2 }), true);
const rPartial = { matches: [{ round: 1, status: "FINISHED" }, { round: 1, status: "SCHEDULED" }] };
const rDone = { matches: [{ round: 1, status: "FINISHED" }, { round: 1, status: "FINISHED" }] };
assert.deepEqual(getCompletedRounds(rPartial), []);
assert.deepEqual(getCompletedRounds(rDone), [1]);
assert.deepEqual(getNewlyCompletedRounds(rPartial, rDone), [1]);
assert.deepEqual(getNewlyCompletedRounds(rDone, rDone), []);
// ESPN bra.1 patch + cross-check (ignora temporada diferente)
const espnSample = {
  season: { year: 2027 },
  events: [{
    date: "2027-01-28T00:30Z",
    competitions: [{
      status: { type: { name: "STATUS_FULL_TIME", state: "post", completed: true } },
      venue: { fullName: "Maracanã", address: { city: "Rio de Janeiro" } },
      competitors: [
        { homeAway: "home", score: "2", team: { shortDisplayName: "Fluminense", displayName: "Fluminense", abbreviation: "FLU" } },
        { homeAway: "away", score: "1", team: { shortDisplayName: "Mirassol", displayName: "Mirassol", abbreviation: "MIR" } },
      ],
    }],
  }],
};
assert.equal(normalizeEspnScoreboard(espnSample, comp, 2026), null);
const espnPatch = normalizeEspnScoreboard(espnSample, comp, 2027);
assert.equal(espnPatch.matches.length, 1);
assert.equal(espnPatch.matches[0].id, "1-FLU-MIR");
assert.equal(espnPatch.matches[0].status, "FINISHED");
const patched = applyEspnPatchToCompetition(comp, espnPatch);
assert.deepEqual(patched.matches.find((m) => m.id === "1-FLU-MIR").score.regular, { home: 2, away: 1 });
assert.equal(patched.matches.length, 380);
assert.equal(crossCheckScores([{ id: "1-FLU-MIR", status: "FINISHED", homeGoals: 2, awayGoals: 1 }], espnPatch.matches).length, 0);
assert.equal(crossCheckScores([{ id: "1-FLU-MIR", status: "FINISHED", homeGoals: 3, awayGoals: 1 }], espnPatch.matches).length, 1);
assert.equal(syncFallbackInHtml(), false, "index.html já deve estar sincronizado com data/");

// 11) Poisson e Monte Carlo multi-competição
const model = computeTeamRatings(comp, {}, { teamsById });
assert.ok(model.homeAvg > model.awayAvg);
const [sh, sa] = simulateMatchScore("FLA", "PAL", model, () => 0.4);
assert.ok(Number.isInteger(sh) && Number.isInteger(sa));
const mc = runMonteCarlo(comp, {}, 200, getActiveZones(comp, "G-6"), Math.random, { teamsById });
assert.ok(Math.abs(Object.values(mc.byTeam).reduce((a, t) => a + t.titlePct, 0) - 100) < 1.5);
assert.ok(Math.abs(Object.values(mc.byTeam).reduce((a, t) => a + t.libPct, 0) - 600) < 3);
assert.ok(Math.abs(Object.values(mc.byTeam).reduce((a, t) => a + t.z4Pct, 0) - 400) < 3);
const mcMath = runMonteCarlo(mathComp, {}, 100, 6);
assert.equal(mcMath.byTeam.T1.titlePct, 100);
assert.equal(mcMath.byTeam.T20.z4Pct, 100);

// 12) Gamificação, evolução, Head-to-Head (sigilo desligado por padrão) e resumo WhatsApp
const gComp = {
  id: "gami-2027",
  name: "Liga Teste",
  season: 2027,
  type: "league",
  teamIds: ["A", "B"],
  rules: { scoring: { cravada: 3, vencedor: 1, isolada: 0 } },
  matches: [
    { id: "1-A-B", competitionId: "gami-2027", stageId: "regular", round: 1, home: "A", away: "B", status: "FINISHED", score: { regular: { home: 2, away: 1 } } },
    { id: "2-B-A", competitionId: "gami-2027", stageId: "regular", round: 2, home: "B", away: "A", status: "FINISHED", score: { regular: { home: 0, away: 2 } } },
    { id: "3-A-B", competitionId: "gami-2027", stageId: "regular", round: 3, home: "A", away: "B", status: "FINISHED", score: { regular: { home: 1, away: 1 } } },
    { id: "4-B-A", competitionId: "gami-2027", stageId: "regular", round: 4, home: "B", away: "A", status: "SCHEDULED", score: { regular: { home: null, away: null } } },
  ],
};
const gUsers = [
  { id: "u1", name: "Ana", picksByCompetition: { "gami-2027": { "1-A-B": { home: "2", away: "1" }, "2-B-A": { home: "0", away: "2" }, "3-A-B": { home: "1", away: "1" }, "4-B-A": { home: "1", away: "0" } } } },
  { id: "u2", name: "Beto", picksByCompetition: { "gami-2027": { "1-A-B": { home: "2", away: "1" }, "2-B-A": { home: "1", away: "0" }, "3-A-B": { home: "2", away: "0" } } } },
];
const hl = computeRoundHighlights(gUsers, gComp, 3);
assert.equal(hl.craque.id, "u1");
assert.equal(hl.lanterna.id, "u2");
assert.equal(hl.reiCravada.id, "u1");
const deltas = computeRankingDeltas(gUsers, gComp);
assert.equal(deltas.u1, 0);
const formBadges = computeUserFormAndBadges(gUsers, gComp, { activeRound: 4 });
assert.ok(formBadges.u1.badges.some((b) => b.id === "sniper"));
assert.ok(formBadges.u1.badges.some((b) => b.id === "completo"));
assert.ok(!formBadges.u2.badges.some((b) => b.id === "completo"));
assert.ok(!JSON.stringify(formBadges).toLowerCase().includes("chup"));
const evo = computeEvolutionSeries(gUsers, gComp);
assert.deepEqual(evo.rounds, [1, 2, 3]);
assert.deepEqual(evo.series.find((s) => s.id === "u1").points, [3, 6, 9]);
const h2h = computeHeadToHead(gUsers[0], gUsers[1], gComp, null);
assert.equal(h2h.summary.aWins, 2);
assert.equal(h2h.summary.bWins, 0);
assert.equal(h2h.summary.ties, 1);
assert.equal(h2h.summary.diffs, 3);
const wpp = formatWhatsappSummary({ competition: gComp, activeRound: 3, activeUser: gUsers[0], rankingRows: computeUserScoreboard(gUsers, gComp, null), highlights: hl });
assert.ok(wpp.includes("Craque da 3ª"));
assert.ok(wpp.includes("Lanterna da 3ª"));
const wppPre = formatWhatsappSummary({ competition: gComp, activeRound: 4, activeUser: gUsers[0], rankingRows: [], highlights: null, teamsById: { A: { name: "Time A" }, B: { name: "Time B" } } });
assert.ok(wppPre.includes("Palpites de Ana"));
assert.ok(html.includes("h2hPrivacy: false"), "Sigilo no Head-to-Head deve vir desligado por padrão");

// 13) Modo TV / Broadcast, BroadcastChannel, Chroma/Transparent e Undo
assert.ok(html.includes('id="tv-operator-bar"'));
assert.ok(html.includes('id="btn-undo"'));
assert.ok(html.includes("BroadcastChannel") && html.includes("barfc_live_v1"));
assert.ok(html.includes('data-tv="true"') && html.includes('data-bg="chroma"') && html.includes('data-bg="transparent"'));
assert.ok(html.includes('data-scene="1"') && html.includes('data-scene="5"'));
assert.ok(html.includes("undoStack") && html.includes("window.confirm"));

// 14) Fase 2: Animações nativas Broadcast (View Transitions + FLIP)
let vtRan = 0;
runViewTransition(() => { vtRan++; });
assert.equal(vtRan, 1, "Fallback sem startViewTransition deve executar diretamente");
let vtCalled = false;
const prevDoc = globalThis.document;
globalThis.document = {
  startViewTransition: (cb) => { vtCalled = true; cb(); },
  getElementById: () => null,
};
runViewTransition(() => { vtRan++; });
assert.equal(vtCalled, true);
assert.equal(vtRan, 2);
let flipped = false;
animateStandingsReorder(() => { flipped = true; });
assert.equal(flipped, true, "FLIP sem DOM deve executar renderFn sem erro");
// Mock de tbody com troca de ordem para validar classes flip-up / flip-down
const makeRow = (id, top) => {
  const classes = new Set();
  return {
    dataset: { teamId: id },
    style: {},
    offsetWidth: 0,
    getBoundingClientRect: () => ({ top }),
    classList: {
      add: (c) => classes.add(c),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      has: (c) => classes.has(c),
    },
  };
};
let rowsNow = [makeRow("A", 100), makeRow("B", 140)];
const mockTbody = { querySelectorAll: () => rowsNow };
globalThis.document = { getElementById: () => mockTbody };
animateStandingsReorder(() => { rowsNow = [makeRow("B", 100), makeRow("A", 140)]; });
assert.equal(rowsNow[0].classList.has("flip-up"), true);
assert.equal(rowsNow[1].classList.has("flip-down"), true);
globalThis.document = prevDoc;
assert.ok(html.includes("startViewTransition") && html.includes("barfcFlipUp") && html.includes("prefers-reduced-motion"));

// 15) Fase 3: Dados dos gráficos ECharts + fallback SVG
assert.ok(fs.existsSync(new URL("./assets/vendor/echarts.min.js", import.meta.url)));
assert.ok(html.includes("ensureEChartsLoaded") && html.includes("./assets/vendor/echarts.min.js"));
assert.ok(html.includes('data-tab="analytics"') && html.includes('data-scene="6"'));
assert.equal(resolveBroadcastClubColor("#222222", true), "#cbd5e1");
assert.equal(resolveBroadcastClubColor("#0033a0", true), "#0033a0");
const bump = computeBolaoPositionSeries(evo);
assert.deepEqual(bump.rounds, [1, 2, 3]);
assert.deepEqual(bump.series.find((s) => s.id === "u1").positions, [1, 1, 1]);
assert.deepEqual(bump.series.find((s) => s.id === "u2").positions, [2, 2, 2]);
const radar = computeClubRadarMetrics("FLA", "PAL", comp, {}, teamsById);
assert.equal(radar.indicators.length, 5);
assert.equal(radar.home.values.length, 5);
assert.equal(radar.away.values.length, 5);
const bars = computeTopProbBars(mc, base.table, "title", 5, true);
assert.equal(bars.length, 5);
assert.ok(bars[0].value >= bars[4].value);
// Fallback SVG quando window.echarts não existe
const prevEcharts = globalThis.echarts;
delete globalThis.echarts;
const mockEvoEl = { innerHTML: "", insertAdjacentHTML: function (_, s) { this.innerHTML = s + this.innerHTML; } };
globalThis.document = { getElementById: () => mockEvoEl };
renderEvolutionSmartView({ evolution: evo, mode: "position" });
assert.ok(mockEvoEl.innerHTML.includes("<polyline"), "Sem ECharts deve fazer fallback para SVG");
globalThis.document = prevDoc;
if (prevEcharts !== undefined) globalThis.echarts = prevEcharts;

// 16) Extras Broadcast (Lower Third, Termômetro, Duelo da Rodada e Escala Celular)
assert.ok(html.includes('id="tv-lower-third"') && html.includes("showLowerThird"));
assert.ok(html.includes("form-thermo") && html.includes("🔥") && html.includes("🧊"));
assert.ok(html.includes("hero-duel") && html.includes("pickFeaturedRoundMatch"));
assert.ok(html.includes('data-scale="lg"') && html.includes('id="btn-tv-scale"'));

// 17) Paginação da agenda do clube (máx. 10 jogos por página)
assert.ok(html.includes('id="club-pagination"') && html.includes("CLUB_PAGE_SIZE = 10") && html.includes("data-club-page"));

// 18) Persistência na nuvem (Firebase), regras de segurança e modal LGPD
assert.equal(isCloudConfigured(), true);
const rulesText = fs.readFileSync(new URL("./firestore.rules", import.meta.url), "utf8");
assert.ok(rulesText.includes("allow read: if true;") && rulesText.includes("isProducer()") && rulesText.includes("allow delete: if false;"));
assert.ok(!rulesText.includes("yanreis19@gmail.com"), "firestore.rules público não deve expor e-mail pessoal");
assert.ok(html.includes('id="btn-menu-auth"') && html.includes('id="cloud-status-badge"') && html.includes('id="legal-dialog"'));
assert.ok(html.includes("Termos de Uso") && html.includes("LGPD"));

// 19) Etapa 1 Multi-Grupo: service + regras Firestore
assert.equal(normalizeInviteCode("Resenha 26!"), "RESENHA26");
assert.equal(isValidInviteCode(normalizeInviteCode("Resenha 26!")), true);
assert.equal(isValidInviteCode("AB"), false);
assert.equal(isValidInviteCode(generateInviteCode("BAR FC")), true);
assert.ok(rulesText.includes("match /groups/{groupId}") && rulesText.includes("match /members/{userId}") && rulesText.includes("match /predictions/{predId}") && rulesText.includes("match /snapshots/leaderboard"));
assert.ok(html.includes("findGroupByCode") && html.includes("saveMemberPrediction"));

// 20) Etapa 2 Multi-Grupo: modal, convite via URL e escape XSS
assert.equal(getInviteCodeFromSearch("?grupo=Resenha%2026!"), "RESENHA26");
assert.equal(getInviteCodeFromSearch("?foo=bar"), "");
assert.equal(buildGroupInviteUrl("https://yanreis19.github.io/chutao-barfc/#abc", "resenha 26"), "https://yanreis19.github.io/chutao-barfc/?grupo=RESENHA26");
const modalOut = renderGroupModalBody({ user: null, pendingInviteCode: "RESENHA26", pendingInviteGroup: { id: "resenha26", name: "<img src=x>", inviteCode: "RESENHA26", hideOpenPicks: false } });
assert.ok(modalOut.includes("Entrar com Google") && modalOut.includes("&lt;img src=x&gt;") && !modalOut.includes("<img src=x>"));
const modalLoggedOutPrivate = renderGroupModalBody({ user: null, activeGroup: { id: "priv", name: "Segredo", inviteCode: "PRIV1" }, recentGroups: [{ id: "priv", name: "Segredo", inviteCode: "PRIV1" }] });
assert.ok(!modalLoggedOutPrivate.includes("Segredo") && !modalLoggedOutPrivate.includes("PRIV1"), "Grupo ativo e lista local devem ficar ocultos quando deslogado");
const modalActive = renderGroupModalBody({ user: { uid: "u1", displayName: "Yan" }, activeGroup: { id: "resenha26", name: "Resenha", inviteCode: "RESENHA26", visibility: "invite", hideOpenPicks: true }, recentGroups: [{ id: "resenha26", name: "Resenha", inviteCode: "RESENHA26" }] });
assert.ok(modalActive.includes("btn-group-save-picks") && modalActive.includes("btn-group-copy-invite") && modalActive.includes("RESENHA26"));
assert.ok(html.includes('id="groups-dialog"') && html.includes('id="btn-menu-groups"') && html.includes("resolvePendingInvite"));

// 21) Etapa 3 Multi-Grupo: ranking do grupo, Top 10 e seletor TV
const lbRows = buildGroupLeaderboardRows({
  members: [
    { id: "m1", displayName: "Ana" },
    { id: "m2", displayName: "<script>alert(1)</script>" },
  ],
  predictions: [
    { id: "m1", picksByCompetition: { "gami-2027": { "1-A-B": { home: "2", away: "1" } } } },
    { id: "m2", picksByCompetition: { "gami-2027": { "1-A-B": { home: "1", away: "0" } } } },
  ],
  competition: gComp,
  scoringRules: { cravada: 5, vencedor: 2, isolada: 0 },
});
assert.equal(lbRows[0].id, "m1");
assert.equal(lbRows[0].pts, 5);
assert.equal(lbRows[1].pts, 2);
const lbHtml = renderGroupLeaderboardView({
  group: { id: "resenha26", name: "Resenha", inviteCode: "RESENHA26", hideOpenPicks: false },
  rows: lbRows,
  source: "snapshot",
  isAdmin: true,
});
assert.ok(lbHtml.includes("btn-group-lb-publish") && lbHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;") && !lbHtml.includes("<script>alert(1)</script>"));
assert.ok(renderGroupLeaderboardView({ group: null }).includes("Nenhum grupo ativo"));
assert.ok(html.includes('id="group-leaderboard-panel"') && html.includes('data-tab="groups"') && html.includes('id="tv-group-source"'));
assert.ok(html.includes('id="active-mode-banner"') && html.includes("btn-mode-save-group") && html.includes("saveActiveGroupPicks") && html.includes("btn-mode-exit-group") && html.includes("Visualizando Apresentadores"));

// 22) Blindagem AppSec Pacote 1 (ECharts XSS, sem e-mail público, regras endurecidas)
const bumpSrc = fs.readFileSync(new URL("./src/charts/bump-chart.js", import.meta.url), "utf8");
const radarSrc = fs.readFileSync(new URL("./src/charts/radar-chart.js", import.meta.url), "utf8");
const probsSrc = fs.readFileSync(new URL("./src/charts/probs-bar-chart.js", import.meta.url), "utf8");
assert.ok(bumpSrc.includes('renderMode: "richText"') && radarSrc.includes('renderMode: "richText"') && probsSrc.includes('renderMode: "richText"'));
const cloudSrc = fs.readFileSync(new URL("./src/services/cloud-sync.js", import.meta.url), "utf8");
assert.ok(!cloudSrc.includes("currentUser.email") && !cloudSrc.includes("user.email"));
assert.ok(rulesText.includes("allow list: if resource.data.visibility == \"public\""));
assert.ok(rulesText.includes("request.resource.data.inviteCode == resource.data.inviteCode"));
assert.ok(rulesText.includes("rules.cravada <= 20") && rulesText.includes('size() <= 450'));

// 23) Blindagem AppSec Pacote 2 (atomicidade, zip-bomb, prototype pollution, esc ', cooldown, pagehide)
assert.equal(esc("d'água"), "d&#39;água");
const protoPayload = JSON.stringify({ v: 2, a: "u1", u: [{ i: "u1", n: "A", c: { __proto__: { "1-A-B": ["9", "9"] }, "brasileirao-serie-a-2027": { constructor: ["1", "0"], "1-A-B": ["2", "1"] } } }] });
const protoDecoded = decodeStoreFromHash(`#bolao=${toBase64Url(protoPayload)}`);
assert.ok(protoDecoded);
assert.equal(Object.prototype.hasOwnProperty.call(protoDecoded.users[0].picksByCompetition, "__proto__"), false);
assert.equal(Object.getPrototypeOf(protoDecoded.users[0].picksByCompetition), Object.prototype);
assert.equal(Object.prototype.hasOwnProperty.call(protoDecoded.users[0].picksByCompetition["brasileirao-serie-a-2027"], "constructor"), false);
assert.deepEqual(protoDecoded.users[0].picksByCompetition["brasileirao-serie-a-2027"]["1-A-B"], { home: "2", away: "1" });
const groupsSvcSrc = fs.readFileSync(new URL("./src/services/groups-service.js", import.meta.url), "utf8");
assert.ok(groupsSvcSrc.includes("writeBatch(ctx.db)") && groupsSvcSrc.includes("batch.commit()"));
const storageSrc = fs.readFileSync(new URL("./src/domain/storage.js", import.meta.url), "utf8");
assert.ok(storageSrc.includes("MAX_DECOMPRESSED_BYTES"));
assert.ok(html.includes("LB_REFRESH_COOLDOWN_MS") && html.includes("pagehide"));

assert.ok(html.includes('data-mode="official"') && html.includes('data-mode="simulated"') && html.includes("Classificação oficial (sem palpites)"));

// 24) Edição de participantes (oficial + grupo) e visualização de palpites dos membros
assert.ok(html.includes('id="btn-rename-user"') && html.includes("form-group-rename-self") && html.includes("updateOwnGroupDisplayName"));
const lbDetailHtml = renderGroupLeaderboardView({
  group: { id: "resenha26", name: "Resenha", inviteCode: "RESENHA26", hideOpenPicks: false },
  rows: lbRows,
  source: "live",
  selectedMemberId: "m1",
  selectedMemberPicks: { "gami-2027": { "1-A-B": { home: "2", away: "1" } } },
  competition: gComp,
  activeRound: 1,
  teamsById: { A: { id: "A", name: "Time A" }, B: { id: "B", name: "Time B" } },
  canViewOpenPicks: true,
});
assert.ok(lbDetailHtml.includes("Palpites de Ana") && lbDetailHtml.includes("2×1") && lbDetailHtml.includes("+3"));
const lbMaskedHtml = renderGroupLeaderboardView({
  group: { id: "resenha26", name: "Resenha", inviteCode: "RESENHA26", hideOpenPicks: true },
  rows: lbRows,
  source: "live",
  selectedMemberId: "m1",
  selectedMemberPicks: { "gami-2027": { "4-B-A": { home: "1", away: "0" } } },
  competition: gComp,
  activeRound: 4,
  teamsById: { A: { id: "A", name: "Time A" }, B: { id: "B", name: "Time B" } },
  canViewOpenPicks: false,
});
assert.ok(lbMaskedHtml.includes("🔒 Oculto") && !lbMaskedHtml.includes("1×0"));
assert.ok(html.includes('data-in-group') && html.includes('html[data-in-group="true"] #btn-draft-mode') && html.includes('html[data-in-group="true"] #btn-tv-mode'));
assert.ok(html.includes("input-group-join-name") && html.includes("switchOutOfGroupMode") && html.includes("Ver Apresentadores") && html.includes("👥 Participantes"));

// 25) Estatísticas reais (Estratégia A): data/stats.json derivado + fallback Radar/Poisson
const statsComp = {
  season: 2027,
  matches: [
    { id: "1-FLA-PAL", round: 1, home: "FLA", away: "PAL", status: "FINISHED", score: { regular: { home: 2, away: 0 } } },
    { id: "2-PAL-FLA", round: 2, home: "PAL", away: "FLA", status: "FINISHED", score: { regular: { home: 1, away: 1 } } },
  ],
};
const derived = computeDerivedStats(statsComp, ["FLA", "PAL"]);
assert.equal(derived.clubs.FLA.cleanSheets, 1);
assert.equal(derived.clubs.FLA.home.gf, 2);
assert.equal(derived.clubs.PAL.away.ga, 2);
assert.equal(derived.clubs.FLA.btts, 1);
assert.equal(derived.h2h[h2hKey("PAL", "FLA")].total, 2);
assert.equal(derived.h2h[h2hKey("PAL", "FLA")].wins.FLA, 1);
assert.equal(derived.h2h[h2hKey("PAL", "FLA")].draws, 1);
const simPayload = buildStatsPayload({
  competition: statsComp,
  teams: [{ id: "FLA" }, { id: "PAL" }],
  espnClubStats: { FLA: { possessionPct: 60, shotsPerGame: 15 }, PAL: { possessionPct: 52, shotsPerGame: 12 } },
});
assert.equal(simPayload.source, "derived-local+espn");
assert.equal(computeClubRadarMetrics("FLA", "PAL", comp, {}, teamsById).mode, "simulated");
assert.equal(computeClubRadarMetrics("FLA", "PAL", comp, {}, teamsById, simPayload).mode, "real");
assert.ok(fs.existsSync(new URL("./data/stats.json", import.meta.url)));

// 26) Itens 1, 3 e 5: ordenação cronológica, H2H/CS no Hero Duel e preservação de palpites travados
assert.deepEqual(computeLockedMatchIds(statsComp), ["1-FLA-PAL", "2-PAL-FLA"]);
assert.deepEqual(
  computeLockedMatchIds({ matches: [{ id: "m-past", status: "SCHEDULED", date: "2020-01-01T00:00:00Z" }, { id: "m-future", status: "SCHEDULED", date: "2099-01-01T00:00:00Z" }] }, Date.parse("2027-01-01T00:00:00Z")),
  ["m-past"]
);
const guarded = mergePreservingLockedPicks(
  { "gami-2027": { "1-A-B": { home: "9", away: "9" }, "4-B-A": { home: "1", away: "0" } } },
  { "gami-2027": { "1-A-B": { home: "2", away: "1" } } },
  "gami-2027",
  new Set(["1-A-B"])
);
assert.deepEqual(guarded["gami-2027"]["1-A-B"], { home: "2", away: "1" });
assert.deepEqual(guarded["gami-2027"]["4-B-A"], { home: "1", away: "0" });
assert.ok(html.includes("Date.parse(a.date)") && html.includes("Últ.:") && html.includes("CS: "));
assert.ok(html.includes('standingsMode: "official"') && html.includes("getLatestCompletedRound"));
assert.ok(html.includes("Probabilidades: ON") && html.includes('id="btn-exit-tv-preview"') && !html.includes('html[data-tv="true"] .standings-filters,'));
assert.ok(html.includes("Aguardando dados reais") && html.includes("analytics-radar-card") && html.includes("scrollIntoView"));
assert.ok(html.includes("getActivePicks") && html.includes("myPicksByCompetition") && html.includes('id="group-save-footer"') && html.includes("btn-footer-save-group"));
assert.ok(html.includes("h2h-source-pills") && html.includes("data-h2h-source"));
assert.ok(html.includes("browserSessionPersistence") && html.includes("browserLocalPersistence") && html.includes('id="check-group-remember"'));

console.log("OK: todas as verificações passaram.");
