import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { clamp } from "../src/domain/utils.js";
import {
  CANONICAL_TEAM_CODES,
  fetchJsonWithRetry,
  normalizeTeamKey,
  resolveDefaultCompPath,
} from "./sync-brasileirao.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const DEFAULT_COMP_PATH = resolveDefaultCompPath(ROOT_DIR);
const DEFAULT_TEAMS_PATH = path.resolve(ROOT_DIR, "data", "teams.json");
const DEFAULT_OUT_PATH = path.resolve(ROOT_DIR, "data", "stats.json");
const DEFAULT_ENV_PATH = path.resolve(ROOT_DIR, ".env");

const GE_API_BASE = "https://api.globoesporte.globo.com";
const GE_TABELA_UUID = "d1a37fa4-e948-43a6-ba53-ab24ab3a45b1";
const ESPN_CORE_BASE = "https://sports.core.api.espn.com/v2/sports/soccer/leagues/bra.1";
const ESPN_SITE_BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer/bra.1";
const DEFAULT_FIRESTORE_DOC_PATH = "public_data/brasileirao_stats";

const DEFAULT_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json",
};

// Reaproveita o mapa canônico de sync-brasileirao.mjs e adiciona aliases/siglas extras das APIs.
export const TEAM_ALIASES = {
  ...CANONICAL_TEAM_CODES,
  "atletico pr": "CAP",
  "gremio novorizontino": "NOV",
  "bra": "RBB",
  "vil": "VNO",
  "ec vitoria": "VIT",
};

// IDs numéricos estáveis verificados ao vivo na temporada 2027 (evita quebra se nome/sigla mudar).
export const ESPN_TEAM_ID_TO_CODE = {
  3458: "CAP",
  7632: "CAM",
  9967: "BAH",
  874: "COR",
  3456: "CFC",
  2022: "CRU",
  819: "FLA",
  3445: "FLU",
  6272: "FOR",
  6273: "GRE",
  6270: "JUV",
  9169: "MIR",
  18127: "NOV",
  2029: "PAL",
  6079: "RBB",
  2674: "SAN",
  2026: "SAO",
  3454: "VAS",
  9973: "VNO",
  3457: "VIT",
};

export const GE_TEAM_ID_TO_CODE = {
  293: "CAP",
  282: "CAM",
  265: "BAH",
  264: "COR",
  294: "CFC",
  283: "CRU",
  262: "FLA",
  266: "FLU",
  356: "FOR",
  284: "GRE",
  286: "JUV",
  2305: "MIR",
  271: "NOV",
  275: "PAL",
  280: "RBB",
  277: "SAN",
  276: "SAO",
  267: "VAS",
  315: "VNO",
  287: "VIT",
};

const emptyClub = () => ({
  played: 0,
  cleanSheets: 0,
  btts: 0,
  home: { j: 0, gf: 0, ga: 0 },
  away: { j: 0, gf: 0, ga: 0 },
  last5: [],
});

export function h2hKey(a, b) {
  return [String(a), String(b)].sort().join("_");
}

function round1(val) {
  return Math.round(val * 10) / 10;
}

function round2(val) {
  return Math.round(val * 100) / 100;
}

function toHttps(url) {
  return String(url || "").replace(/^http:\/\//i, "https://");
}

function loadEnvFile(envPath = DEFAULT_ENV_PATH) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const eq = line.indexOf("=");
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export function buildTeamResolver(teams = [], { aliases = TEAM_ALIASES, espnIdMap = ESPN_TEAM_ID_TO_CODE, geIdMap = GE_TEAM_ID_TO_CODE } = {}) {
  const validIds = new Set(teams.map((t) => t.id));
  const lookup = new Map();

  for (const t of teams) {
    lookup.set(normalizeTeamKey(t.id), t.id);
    lookup.set(normalizeTeamKey(t.name), t.id);
  }
  for (const [alias, code] of Object.entries(aliases || {})) {
    if (validIds.has(code)) {
      lookup.set(normalizeTeamKey(alias), code);
    }
  }

  return function resolveTeamId({ espnId, geId, sigla, abbreviation, shortName, name } = {}) {
    if (espnId != null && espnIdMap?.[Number(espnId)] && validIds.has(espnIdMap[Number(espnId)])) {
      return espnIdMap[Number(espnId)];
    }
    if (geId != null && geIdMap?.[Number(geId)] && validIds.has(geIdMap[Number(geId)])) {
      return geIdMap[Number(geId)];
    }
    for (const raw of [sigla, abbreviation, shortName, name]) {
      if (!raw) continue;
      const key = normalizeTeamKey(raw);
      if (lookup.has(key)) return lookup.get(key);
      const stripped = key
        .replace(/^(ec|fc|sc|cr|se|ac|fbpa|clube|esporte clube|sport club)\s+/g, "")
        .replace(/\s+(ec|fc|sc|saf|fbpa|rj|sp|mg|rs|pr|ba|ce|go)$/g, "")
        .trim();
      if (stripped && lookup.has(stripped)) return lookup.get(stripped);
    }
    return null;
  };
}

const fetchApiJson = (url, opts = {}) => fetchJsonWithRetry(url, { headers: DEFAULT_HEADERS, timeoutMs: 12000, ...opts });

export function computeDerivedStats(competition, teamIds = []) {
  const clubs = Object.fromEntries(teamIds.map((id) => [id, emptyClub()]));
  const h2h = {};
  const finished = (competition?.matches || [])
    .filter((m) => m.status === "FINISHED" && m.home && m.away && m.score?.regular?.home != null && m.score?.regular?.away != null)
    .sort((a, b) => (a.round || 0) - (b.round || 0));

  for (const m of finished) {
    const hg = Number(m.score.regular.home);
    const ag = Number(m.score.regular.away);
    if (!Number.isFinite(hg) || !Number.isFinite(ag)) continue;

    if (!clubs[m.home]) clubs[m.home] = emptyClub();
    if (!clubs[m.away]) clubs[m.away] = emptyClub();
    const hc = clubs[m.home];
    const ac = clubs[m.away];

    hc.played++; hc.home.j++; hc.home.gf += hg; hc.home.ga += ag;
    ac.played++; ac.away.j++; ac.away.gf += ag; ac.away.ga += hg;
    if (ag === 0) hc.cleanSheets++;
    if (hg === 0) ac.cleanSheets++;
    if (hg > 0 && ag > 0) { hc.btts++; ac.btts++; }

    hc.last5.push(hg > ag ? "V" : hg === ag ? "E" : "D");
    ac.last5.push(ag > hg ? "V" : hg === ag ? "E" : "D");
    if (hc.last5.length > 5) hc.last5.shift();
    if (ac.last5.length > 5) ac.last5.shift();

    const key = h2hKey(m.home, m.away);
    if (!h2h[key]) h2h[key] = { total: 0, draws: 0, wins: {}, goalsFor: {}, last: [] };
    const entry = h2h[key];
    entry.total++;
    entry.goalsFor[m.home] = (entry.goalsFor[m.home] || 0) + hg;
    entry.goalsFor[m.away] = (entry.goalsFor[m.away] || 0) + ag;
    if (hg > ag) entry.wins[m.home] = (entry.wins[m.home] || 0) + 1;
    else if (ag > hg) entry.wins[m.away] = (entry.wins[m.away] || 0) + 1;
    else entry.draws++;
    entry.last.push({ round: m.round || null, home: m.home, away: m.away, hg, ag });
    if (entry.last.length > 5) entry.last.shift();
  }

  return { clubs, h2h };
}

export function computeLockedMatchIds(competition, nowMs = Date.now()) {
  return (competition?.matches || [])
    .filter((m) => {
      if (m.status === "LIVE" || m.status === "FINISHED") return true;
      if (m.status === "SCHEDULED" && m.date) {
        const ts = Date.parse(m.date);
        return !Number.isNaN(ts) && nowMs >= ts;
      }
      return false;
    })
    .map((m) => m.id);
}

function normalizeGeLast5(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((item) => {
      const s = String(item || "").toLowerCase();
      if (s === "v" || s === "win") return "V";
      if (s === "e" || s === "draw") return "E";
      if (s === "d" || s === "loss") return "D";
      return null;
    })
    .filter(Boolean)
    .slice(-5);
}

function extractBalancedJson(str, startIdx) {
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = startIdx; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return str.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

function extractGeV2Block(html, blockName) {
  const marker = `"${blockName}":{"status":200`;
  const idx = html.indexOf(marker);
  if (idx < 0) return null;
  const start = html.indexOf("{", idx);
  if (start < 0) return null;
  const raw = extractBalancedJson(html, start);
  if (!raw) return null;
  try {
    return JSON.parse(raw)?.body || null;
  } catch {
    return null;
  }
}

async function fetchGeV2Snapshot(pageUrl, resolveTeamId, logger, { faseSlug = null } = {}) {
  const parsedUrl = new URL(pageUrl);
  if (parsedUrl.protocol !== "https:") {
    throw new Error(`URL insegura para ge.globo v2 (esperado https://): ${pageUrl}`);
  }
  const res = await fetch(parsedUrl.toString(), {
    headers: {
      "User-Agent": DEFAULT_HEADERS["User-Agent"],
      Accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} em ${pageUrl}`);
  const html = await res.text();
  const standingBody = extractGeV2Block(html, "getStandingData");
  const phases = standingBody?.standings?.multisportStandings;
  if (!Array.isArray(phases) || !phases.length) {
    logger.warn(`[WARN] ge.globo v2 sem classificação embutida em ${pageUrl}.`);
    return null;
  }

  const targetPhase = (faseSlug && phases.find((p) => p.phase?.slug === faseSlug))
    || phases.find((p) => p.phase?.typeID === "1")
    || phases[0];
  const rows = targetPhase?.standing?.[0]?.standings || [];
  if (!rows.length) {
    logger.warn(`[WARN] ge.globo v2 retornou tabela vazia para fase ${targetPhase?.phase?.slug || "?"}.`);
    return null;
  }

  const colVal = (row, slug) => Number((row.standingColumns || []).find((c) => c.slug === slug)?.value) || 0;
  const standings = [];
  const last5ById = {};
  const unmapped = [];

  for (const row of rows) {
    const cd = row?.contestant?.contestantData || {};
    const teamId = resolveTeamId({
      geId: cd.id,
      sigla: cd.abbreviation,
      name: cd.popularName || cd.name,
    });
    if (!teamId) {
      unmapped.push(`${cd.popularName || cd.name || "?"} (${cd.abbreviation || cd.id || "?"})`);
      continue;
    }
    standings.push({
      teamId,
      pos: Number(row.order) || 0,
      pts: colVal(row, "pontos"),
      j: colVal(row, "jogos"),
      v: colVal(row, "vitorias"),
      e: colVal(row, "empates"),
      d: colVal(row, "derrotas"),
      gp: colVal(row, "gols-pro"),
      gc: colVal(row, "gols-contra"),
      sg: colVal(row, "saldo-de-gols"),
    });
    const hist = Array.isArray(row.lastMatches) ? mapGeForm(row.lastMatches) : [];
    if (hist.length) last5ById[teamId] = hist;
  }

  for (const name of unmapped) logger.warn(`[WARN] Clube não mapeado (ge.globo v2): ${name}`);

  const matchesBody = extractGeV2Block(html, "getMatchListData");
  const currentRound = Number(standingBody?.standings?.championshipEdition?.currentRound) || 1;
  const roundMatches = [];
  for (const grp of matchesBody?.matches || []) {
    if (faseSlug && grp.phaseSlug && grp.phaseSlug !== faseSlug) continue;
    for (const item of grp.items || []) {
      const m = item?.match;
      if (!m) continue;
      const home = resolveTeamId({
        geId: m.firstContestant?.id,
        sigla: m.firstContestant?.abbreviation,
        name: m.firstContestant?.popularName || m.firstContestant?.name,
      });
      const away = resolveTeamId({
        geId: m.secondContestant?.id,
        sigla: m.secondContestant?.abbreviation,
        name: m.secondContestant?.popularName || m.secondContestant?.name,
      });
      if (!home || !away) continue;
      const status = m.moment === "FINISHED" ? "FINISHED" : (m.moment === "NOW" ? "LIVE" : "SCHEDULED");
      const isoDate = m.startDate
        ? (m.startHour ? `${m.startDate}T${m.startHour}-03:00` : `${m.startDate}T00:00:00-03:00`)
        : null;
      roundMatches.push({
        round: Number(m.round) || Number(grp.round) || currentRound,
        home,
        away,
        homeScore: m.scoreboard?.home ?? null,
        awayScore: m.scoreboard?.away ?? null,
        status,
        dataRealizacao: isoDate,
      });
    }
  }

  logger.log(`[OK] ge.globo v2: ${standings.length} clubes mapeados | Rodada ${currentRound} (${roundMatches.length} jogos)`);
  return { round: currentRound, standings, last5ById, roundMatches };
}

async function fetchGeSnapshot(season, resolveTeamId, logger, { uuid: customUuid = null, faseSlug: customFaseSlug = null } = {}) {
  const faseSlug = customFaseSlug || process.env.GE_GLOBO_FASE_SLUG || `fase-unica-campeonato-brasileiro-${season}`;
  const uuid = customUuid || process.env.GE_GLOBO_TABELA_UUID || GE_TABELA_UUID;
  if (!uuid) return null;
  const classifUrl = `${GE_API_BASE}/tabela/${uuid}/fase/${faseSlug}/classificacao/`;
  const payload = await fetchApiJson(classifUrl, { allow404: true });
  if (!payload || !Array.isArray(payload.classificacao) || !payload.classificacao.length) {
    logger.warn(`[WARN] ge.globo retornou classificação vazia para ${season}.`);
    return null;
  }

  const standings = [];
  const last5ById = {};
  const unmapped = [];
  for (const row of payload.classificacao) {
    const teamId = resolveTeamId({ geId: row.equipe_id, sigla: row.sigla, name: row.nome_popular });
    if (!teamId) {
      unmapped.push(`${row.nome_popular || "?"} (${row.sigla || row.equipe_id || "?"})`);
      continue;
    }
    standings.push({
      teamId,
      pos: Number(row.ordem) || 0,
      pts: Number(row.pontos) || 0,
      j: Number(row.jogos) || 0,
      v: Number(row.vitorias) || 0,
      e: Number(row.empates) || 0,
      d: Number(row.derrotas) || 0,
      gp: Number(row.gols_pro) || 0,
      gc: Number(row.gols_contra) || 0,
      sg: Number(row.saldo_gols) || 0,
      aprov: Number(row.aproveitamento) || 0,
      delta: Number(row.variacao) || 0,
    });
    last5ById[teamId] = normalizeGeLast5(row.ultimos_jogos);
  }
  for (const u of unmapped) logger.warn(`[WARN] Clube não mapeado (ge.globo): ${u}`);

  const round = Number(payload.rodada?.atual) || 1;
  let roundMatches = [];
  try {
    const rPayload = await fetchApiJson(`${GE_API_BASE}/tabela/${uuid}/fase/${faseSlug}/rodada/${round}/jogos/`, { allow404: true });
    if (Array.isArray(rPayload)) {
      roundMatches = rPayload
        .map((m) => {
          const home = resolveTeamId({
            geId: m.equipes?.mandante?.id,
            sigla: m.equipes?.mandante?.sigla,
            name: m.equipes?.mandante?.nome_popular,
          });
          const away = resolveTeamId({
            geId: m.equipes?.visitante?.id,
            sigla: m.equipes?.visitante?.sigla,
            name: m.equipes?.visitante?.nome_popular,
          });
          if (!home || !away) return null;
          const bId = String(m.transmissao?.broadcast?.id || "").toUpperCase();
          const status = bId === "ENCERRADA"
            ? "FINISHED"
            : m.jogo_ja_comecou && m.placar_oficial_mandante != null
              ? "LIVE"
              : "SCHEDULED";
          return {
            id: `${round}-${home}-${away}`,
            round,
            home,
            away,
            homeGoals: m.placar_oficial_mandante ?? null,
            awayGoals: m.placar_oficial_visitante ?? null,
            status,
            date: m.data_realizacao || null,
            venue: m.sede?.nome_popular || "",
          };
        })
        .filter(Boolean);
    }
  } catch (err) {
    logger.warn(`[WARN] Falha ao buscar jogos da rodada ${round} no ge.globo: ${err.message}`);
  }

  logger.log(`[OK] ge.globo: ${standings.length} clubes mapeados | Rodada ${round} (${roundMatches.length} jogos)`);
  return { round, standings, last5ById, roundMatches };
}

function statMapFromEspnCore(statsPayload) {
  const map = {};
  for (const cat of statsPayload?.splits?.categories || []) {
    for (const s of cat?.stats || []) {
      const n = Number(s?.value ?? s?.displayValue);
      if (s?.name && Number.isFinite(n)) map[s.name] = n;
    }
  }
  return map;
}

function recordStatsMap(record) {
  const map = {};
  for (const s of record?.stats || []) {
    const n = Number(s?.value ?? s?.displayValue);
    if (s?.name && Number.isFinite(n)) map[s.name] = n;
  }
  return map;
}

function extractEspnTeamIdFromRef(ref) {
  const m = String(ref || "").match(/\/teams\/(\d+)/);
  return m ? Number(m[1]) : null;
}

function parseGamesFromDisplayValue(displayValue) {
  const m = String(displayValue || "").match(/(?:Partidas|Jogos|GP|Matches):\s*(\d+)/i);
  return m ? Number(m[1]) : null;
}

async function fetchEspnCoreSnapshot(season, resolveTeamId, logger, { maxLeaders = 10 } = {}) {
  const clubStats = {};
  const splitsById = {};
  const leaders = { goals: [], assists: [] };

  // 1) Standings com split casa/fora
  const standingsUrl = `${ESPN_CORE_BASE}/seasons/${season}/types/1/groups/1/standings/0?lang=pt&region=br`;
  const stPayload = await fetchApiJson(standingsUrl, { allow404: true });
  const mappedEspnIds = [];

  for (const entry of stPayload?.standings || []) {
    const espnId = extractEspnTeamIdFromRef(entry?.team?.$ref);
    const teamId = resolveTeamId({ espnId });
    if (!teamId) {
      logger.warn(`[WARN] Clube não mapeado (ESPN standings): espnId=${espnId ?? "?"}`);
      continue;
    }
    const overall = recordStatsMap(entry?.records?.[0]);
    splitsById[teamId] = {
      played: overall.gamesPlayed ?? 0,
      home: {
        j: overall.homeGamesPlayed ?? 0,
        gf: overall.homePointsFor ?? 0,
        ga: overall.homePointsAgainst ?? 0,
      },
      away: {
        j: overall.awayGamesPlayed ?? 0,
        gf: overall.awayPointsFor ?? 0,
        ga: overall.awayPointsAgainst ?? 0,
      },
    };
    if (espnId != null) mappedEspnIds.push({ espnId, teamId });
  }

  // Fallback para listar clubes 2027 caso standings ainda esteja vazio na pré-temporada
  if (!mappedEspnIds.length) {
    const teamsList = await fetchApiJson(`${ESPN_CORE_BASE}/seasons/${season}/teams?limit=30&lang=pt&region=br`, { allow404: true });
    for (const item of teamsList?.items || []) {
      const espnId = extractEspnTeamIdFromRef(item?.$ref);
      const teamId = resolveTeamId({ espnId });
      if (!teamId) {
        logger.warn(`[WARN] Clube não mapeado (ESPN teams): espnId=${espnId ?? "?"}`);
        continue;
      }
      if (espnId != null) mappedEspnIds.push({ espnId, teamId });
    }
  }

  // 2) Estatísticas coletivas por clube (com xG/xGA, posse, chutes, clean sheets e cartões)
  const rawTeamMetrics = [];
  const concurrency = 5;
  for (let i = 0; i < mappedEspnIds.length; i += concurrency) {
    const batch = mappedEspnIds.slice(i, i + concurrency);
    const results = await Promise.allSettled(
      batch.map(async ({ espnId, teamId }) => {
        const url = `${ESPN_CORE_BASE}/seasons/${season}/types/1/teams/${espnId}/statistics?lang=pt&region=br`;
        const data = await fetchApiJson(url, { allow404: true, retries: 1 });
        return { teamId, metrics: data ? statMapFromEspnCore(data) : null };
      }),
    );
    for (const r of results) {
      if (r.status === "fulfilled" && r.value.metrics && Object.keys(r.value.metrics).length) {
        rawTeamMetrics.push(r.value);
      }
    }
  }

  // Média da liga para normalizar priorAtt / priorDef (usados em simulation.js)
  const xgVals = rawTeamMetrics.map((x) => x.metrics.avgExpectedGoals).filter((v) => Number.isFinite(v) && v > 0);
  const xgaVals = rawTeamMetrics.map((x) => x.metrics.avgExpectedGoalsConceded).filter((v) => Number.isFinite(v) && v > 0);
  const leagueXgAvg = xgVals.length ? xgVals.reduce((a, b) => a + b, 0) / xgVals.length : null;
  const leagueXgaAvg = xgaVals.length ? xgaVals.reduce((a, b) => a + b, 0) / xgaVals.length : null;

  for (const { teamId, metrics } of rawTeamMetrics) {
    const apps = metrics.appearances > 0 ? metrics.appearances : splitsById[teamId]?.played || 0;
    const entry = {};
    if (apps > 0) entry.played = apps;
    if (Number.isFinite(metrics.cleanSheet)) entry.cleanSheets = metrics.cleanSheet;
    if (Number.isFinite(metrics.possessionPct)) entry.possessionPct = round1(metrics.possessionPct);
    if (apps > 0 && Number.isFinite(metrics.totalShots)) entry.shotsPerGame = round1(metrics.totalShots / apps);
    if (apps > 0 && Number.isFinite(metrics.shotsOnTarget)) entry.shotsOnTargetPerGame = round1(metrics.shotsOnTarget / apps);
    if (Number.isFinite(metrics.yellowCards)) entry.yellowCards = metrics.yellowCards;
    if (Number.isFinite(metrics.redCards)) entry.redCards = metrics.redCards;
    if (Number.isFinite(metrics.avgExpectedGoals)) entry.xgPerGame = round2(metrics.avgExpectedGoals);
    if (Number.isFinite(metrics.avgExpectedGoalsConceded)) entry.xgaPerGame = round2(metrics.avgExpectedGoalsConceded);
    if (leagueXgAvg && Number.isFinite(metrics.avgExpectedGoals) && metrics.avgExpectedGoals > 0) {
      entry.priorAtt = round2(clamp(metrics.avgExpectedGoals / leagueXgAvg, 0.55, 1.65));
    }
    if (leagueXgaAvg && Number.isFinite(metrics.avgExpectedGoalsConceded) && metrics.avgExpectedGoalsConceded > 0) {
      entry.priorDef = round2(clamp(metrics.avgExpectedGoalsConceded / leagueXgaAvg, 0.55, 1.65));
    }
    if (Object.keys(entry).length) clubStats[teamId] = entry;
  }

  // 3) Artilharia e assistências (com cache em memória por $ref)
  const athleteCache = new Map();
  const resolveAthleteName = async (ref) => {
    const url = toHttps(ref);
    if (!url) return null;
    if (athleteCache.has(url)) return athleteCache.get(url);
    try {
      const a = await fetchApiJson(url, { allow404: true, retries: 1, timeoutMs: 8000 });
      const name = a?.displayName || a?.shortName || null;
      athleteCache.set(url, name);
      return name;
    } catch {
      athleteCache.set(url, null);
      return null;
    }
  };

  try {
    const lPayload = await fetchApiJson(`${ESPN_CORE_BASE}/seasons/${season}/types/1/leaders?lang=pt&region=br`, { allow404: true, retries: 1 });
    const cats = lPayload?.categories || [];
    for (const [targetKey, catName] of [["goals", "goalsLeaders"], ["assists", "assistsLeaders"]]) {
      const cat = cats.find((c) => c?.name === catName);
      if (!cat?.leaders?.length) continue;
      for (const item of cat.leaders.slice(0, maxLeaders)) {
        const name = await resolveAthleteName(item?.athlete?.$ref);
        const espnId = extractEspnTeamIdFromRef(item?.team?.$ref);
        const teamId = resolveTeamId({ espnId });
        if (!name) continue;
        leaders[targetKey].push({
          name,
          teamId: teamId || null,
          games: parseGamesFromDisplayValue(item?.displayValue),
          value: Number(item?.value) || 0,
        });
      }
    }
  } catch (err) {
    logger.warn(`[WARN] Falha ao buscar artilharia/assistências (ESPN Core): ${err.message}`);
  }

  logger.log(
    `[OK] ESPN Core: ${Object.keys(clubStats).length} clubes com stats | ` +
    `${leaders.goals.length} artilheiros | ${leaders.assists.length} assistentes`,
  );
  return { clubStats, splitsById, leaders };
}

function pickStat(statsArr, name) {
  const found = (statsArr || []).find((s) => s?.name === name);
  const val = Number(found?.displayValue);
  return Number.isFinite(val) ? val : null;
}

export async function fetchEspnClubStats(expectedSeason, knownIds = new Set()) {
  const acc = {};
  try {
    const sb = await fetchApiJson(`${ESPN_SITE_BASE}/scoreboard`, { allow404: true, retries: 1, timeoutMs: 10000 });
    if (!sb || Number(sb?.season?.year) !== Number(expectedSeason)) return acc;
    const teams = [...knownIds].map((id) => ({ id, name: id }));
    const resolveTeamId = buildTeamResolver(teams);

    const events = (sb.events || []).filter((e) => e?.competitions?.[0]?.status?.type?.completed);
    for (const ev of events.slice(0, 10)) {
      const summary = await fetchApiJson(`${ESPN_SITE_BASE}/summary?event=${encodeURIComponent(ev.id)}`, {
        allow404: true,
        retries: 1,
        timeoutMs: 10000,
      });
      for (const teamBlock of summary?.boxscore?.teams || []) {
        const code = resolveTeamId({
          espnId: teamBlock?.team?.id,
          abbreviation: teamBlock?.team?.abbreviation,
          shortName: teamBlock?.team?.shortDisplayName,
          name: teamBlock?.team?.displayName,
        });
        if (!code || !knownIds.has(code)) continue;
        if (!acc[code]) acc[code] = { n: 0, poss: 0, shots: 0, sot: 0, yellow: 0, red: 0 };
        const t = acc[code];
        t.n++;
        t.poss += pickStat(teamBlock.statistics, "possessionPct") ?? 0;
        t.shots += pickStat(teamBlock.statistics, "totalShots") ?? 0;
        t.sot += pickStat(teamBlock.statistics, "shotsOnTarget") ?? 0;
        t.yellow += pickStat(teamBlock.statistics, "yellowCards") ?? 0;
        t.red += pickStat(teamBlock.statistics, "redCards") ?? 0;
      }
    }
  } catch {
    return acc;
  }

  const out = {};
  for (const [id, t] of Object.entries(acc)) {
    if (!t.n) continue;
    out[id] = {
      possessionPct: round1(t.poss / t.n),
      shotsPerGame: round1(t.shots / t.n),
      shotsOnTargetPerGame: round1(t.sot / t.n),
      yellowCards: t.yellow,
      redCards: t.red,
    };
  }
  return out;
}

const STAT_MERGE_KEYS = [
  "possessionPct",
  "shotsPerGame",
  "shotsOnTargetPerGame",
  "yellowCards",
  "redCards",
  "xgPerGame",
  "xgaPerGame",
  "priorAtt",
  "priorDef",
];

export function buildStatsPayload({
  competition,
  teams = [],
  espnClubStats = {},
  espnSplits = {},
  geSnapshot = null,
  leaders = null,
  source = null,
  prevStats = null,
  nowMs = Date.now(),
}) {
  const teamIds = teams.map((t) => t.id);
  const { clubs, h2h } = computeDerivedStats(competition, teamIds);
  const lockedMatchIds = computeLockedMatchIds(competition, nowMs);
  let hasEspn = false;

  for (const [id, club] of Object.entries(clubs)) {
    const ext = espnClubStats[id] || prevStats?.clubs?.[id];
    const split = espnSplits[id];
    if (split && split.played > club.played) {
      club.played = split.played;
      club.home = split.home;
      club.away = split.away;
    }
    if (geSnapshot?.last5ById?.[id]?.length && !club.last5.length) {
      club.last5 = geSnapshot.last5ById[id];
    }
    if (ext) {
      if (typeof ext.cleanSheets === "number" && ext.cleanSheets > club.cleanSheets) {
        club.cleanSheets = ext.cleanSheets;
      }
      for (const k of STAT_MERGE_KEYS) {
        if (typeof ext[k] === "number" && Number.isFinite(ext[k])) {
          club[k] = ext[k];
          if (k === "possessionPct" || k === "shotsPerGame" || k === "xgPerGame") hasEspn = true;
        }
      }
    }
  }

  const resolvedSource = source || (hasEspn ? "derived-local+espn" : "derived-local");
  const payload = {
    season: Number(competition?.season) || 2027,
    source: resolvedSource,
    round: geSnapshot?.round ?? competition?.currentRound ?? 1,
    lockedMatchIds,
    clubs,
    h2h,
  };

  if (geSnapshot?.standings?.length) {
    payload.standings = geSnapshot.standings;
  }
  if (leaders && (leaders.goals?.length || leaders.assists?.length)) {
    payload.leaders = leaders;
  }
  return payload;
}

// --- Firestore REST API (zero dependência externa; suporta service account JSON local) ---

function base64UrlEncode(input) {
  return Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return { nullValue: null };
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === "string") return { stringValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFirestoreValue) } };
  if (typeof val === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

async function getServiceAccountAccessToken(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64UrlEncode(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: serviceAccount.token_uri || "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsigned);
  const sig = base64UrlEncode(signer.sign(serviceAccount.private_key));

  const res = await fetch(serviceAccount.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${sig}`,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Falha ao obter token OAuth2 do Google (HTTP ${res.status})`);
  const data = await res.json();
  return data.access_token;
}

function loadServiceAccountFromEnv() {
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (rawJson) return JSON.parse(rawJson);
  const filePath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH || process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!filePath) return null;
  const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(ROOT_DIR, filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Credencial Firebase não encontrada em: ${resolved}`);
  }
  return JSON.parse(fs.readFileSync(resolved, "utf8"));
}

export function buildKickoffsMap(competition, geRoundMatches = []) {
  const kickoffs = {};
  const addMatch = (m) => {
    if (!m?.id) return;
    if (m.status === "LIVE" || m.status === "FINISHED") {
      kickoffs[m.id] = 0;
      return;
    }
    if (m.date) {
      const ts = Date.parse(m.date);
      if (Number.isFinite(ts)) kickoffs[m.id] = ts;
    }
  };
  for (const m of competition?.matches || []) addMatch(m);
  for (const m of geRoundMatches || []) addMatch(m);
  return kickoffs;
}

async function publishToFirestore(docPayload, docPath, logger, { kickoffsDoc = null } = {}) {
  const sa = loadServiceAccountFromEnv();
  if (!sa) {
    logger.log("[SKIP] Firestore: nenhuma credencial configurada (defina FIREBASE_SERVICE_ACCOUNT_PATH ou GOOGLE_APPLICATION_CREDENTIALS no .env).");
    return false;
  }
  const projectId = process.env.FIREBASE_PROJECT_ID || sa.project_id;
  if (!projectId) throw new Error("project_id ausente na credencial do Firestore.");

  const accessToken = await getServiceAccountAccessToken(sa);
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };
  const writeDoc = async (targetPath, data) => {
    const cleanDocPath = targetPath.replace(/^\/+/, "");
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${cleanDocPath}`;
    const body = JSON.stringify({ fields: toFirestoreValue(data).mapValue.fields });
    const res = await fetch(url, { method: "PATCH", headers, body, signal: AbortSignal.timeout(12000) });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Firestore HTTP ${res.status} (${cleanDocPath}): ${errText.slice(0, 200)}`);
    }
    logger.log(`[OK] Firestore atualizado: ${projectId}/${cleanDocPath}`);
  };

  await writeDoc(docPath, docPayload);
  if (kickoffsDoc?.path && kickoffsDoc?.data) {
    await writeDoc(kickoffsDoc.path, kickoffsDoc.data);
  }
  return true;
}

function resolveCompetitionConfig(compIdArg = null) {
  const idxPath = path.resolve(ROOT_DIR, "data", "competitions", "index.json");
  if (!fs.existsSync(idxPath)) {
    return {
      compId: compIdArg || "brasileirao-serie-a-2027",
      compPath: DEFAULT_COMP_PATH,
      outPath: DEFAULT_OUT_PATH,
      firestoreDoc: DEFAULT_FIRESTORE_DOC_PATH,
      isDefault: true,
    };
  }
  const idx = JSON.parse(fs.readFileSync(idxPath, "utf8"));
  const targetId = compIdArg || idx.defaultCompetitionId || "brasileirao-serie-a-2027";
  const entry = (idx.competitions || []).find((c) => c.id === targetId);
  if (!entry) {
    throw new Error(`Competição "${targetId}" não encontrada em data/competitions/index.json.`);
  }
  const isDefault = targetId === (idx.defaultCompetitionId || "brasileirao-serie-a-2027");
  const slug = targetId.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return {
    compId: targetId,
    compPath: path.resolve(ROOT_DIR, entry.file),
    outPath: path.resolve(ROOT_DIR, entry.statsFile || (isDefault ? "data/stats.json" : `data/stats/${targetId}.json`)),
    firestoreDoc: entry.firestoreStatsDoc || (isDefault ? DEFAULT_FIRESTORE_DOC_PATH : `public_data/${slug}_stats`),
    isDefault,
  };
}

function parseCliArgs(argv) {
  const opts = {
    compId: null,
    dryRun: false,
    season: null,
    forceSeason: false,
    outPath: null,
    firestoreDoc: null,
  };
  for (const arg of argv) {
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--force-season") opts.forceSeason = true;
    else if (arg.startsWith("--comp=")) opts.compId = arg.split("=")[1].trim();
    else if (arg.startsWith("--season=")) opts.season = Number(arg.split("=")[1]);
    else if (arg.startsWith("--out=")) opts.outPath = path.resolve(ROOT_DIR, arg.split("=")[1]);
    else if (arg.startsWith("--firestore-doc=")) opts.firestoreDoc = arg.split("=")[1];
  }
  return opts;
}

export function comparableSnapshot(doc) {
  if (!doc) return null;
  const { updatedAt, competitionId, ...rest } = doc;
  return JSON.stringify(rest);
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, filePath);
}

export function patchCompetitionMatchesFromGe(comp, roundMatches = [], currentRound = null) {
  if (!comp || !Array.isArray(comp.matches) || !Array.isArray(roundMatches) || !roundMatches.length) {
    return { updatedComp: comp, patchedCount: 0, changed: false };
  }
  const byKey = new Map();
  for (const rm of roundMatches) {
    if (!rm?.home || !rm?.away) continue;
    byKey.set(`${rm.round || ""}-${rm.home}-${rm.away}`, rm);
    byKey.set(`${rm.home}-${rm.away}`, rm);
  }

  let patchedCount = 0;
  let changed = false;
  const nextMatches = comp.matches.map((m) => {
    const hit = byKey.get(`${m.round || ""}-${m.home}-${m.away}`) || byKey.get(`${m.home}-${m.away}`);
    if (!hit) return m;
    let next = m;
    const ensureClone = () => { if (next === m) next = { ...m, score: { ...(m.score || {}), regular: { ...(m.score?.regular || { home: null, away: null }) } } }; };

    if (hit.dataRealizacao && hit.dataRealizacao !== m.date && Number.isFinite(Date.parse(hit.dataRealizacao))) {
      ensureClone();
      next.date = hit.dataRealizacao;
    }
    const hg = Number(hit.homeScore);
    const ag = Number(hit.awayScore);
    const hasValidScores = hit.homeScore != null && hit.awayScore != null && Number.isInteger(hg) && Number.isInteger(ag) && hg >= 0 && ag >= 0;
    if (hasValidScores && (hit.status === "LIVE" || hit.status === "FINISHED")) {
      if (m.score?.regular?.home !== hg || m.score?.regular?.away !== ag) {
        ensureClone();
        next.score.regular = { home: hg, away: ag };
      }
      if (m.status !== hit.status && !(m.status === "FINISHED" && hit.status !== "FINISHED")) {
        ensureClone();
        next.status = hit.status;
      }
    }
    if (next !== m) {
      patchedCount++;
      changed = true;
    }
    return next;
  });

  const nextRound = Number.isFinite(Number(currentRound)) && Number(currentRound) > 0
    ? Number(currentRound)
    : comp.currentRound;
  const roundChanged = nextRound !== comp.currentRound;
  if (roundChanged) changed = true;

  if (!changed) return { updatedComp: comp, patchedCount: 0, changed: false };
  return {
    updatedComp: {
      ...comp,
      currentRound: nextRound,
      updatedAt: new Date().toISOString(),
      matches: nextMatches,
    },
    patchedCount,
    changed: true,
  };
}

async function main() {
  loadEnvFile();
  const opts = parseCliArgs(process.argv.slice(2));
  const compCfg = resolveCompetitionConfig(opts.compId);
  const outPath = opts.outPath || compCfg.outPath;
  const defaultOutForComp = compCfg.outPath;
  const firestoreDoc = opts.firestoreDoc || (compCfg.isDefault ? process.env.FIRESTORE_STATS_DOC_PATH : null) || compCfg.firestoreDoc;

  const comp = JSON.parse(fs.readFileSync(compCfg.compPath, "utf8"));
  const allTeams = JSON.parse(fs.readFileSync(DEFAULT_TEAMS_PATH, "utf8"));
  const compTeamSet = Array.isArray(comp.teamIds) && comp.teamIds.length ? new Set(comp.teamIds) : null;
  const teams = compTeamSet ? allTeams.filter((t) => compTeamSet.has(t.id)) : allTeams;
  const prev = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, "utf8")) : null;
  const compSeason = Number(comp.season) || 2027;
  const targetSeason = Number.isFinite(opts.season) && opts.season > 2000 ? opts.season : compSeason;
  const syncCfg = comp.sync || {};
  const isBrasileiraoDefault = compCfg.isDefault && !syncCfg.geTabelaUuid && !syncCfg.espnLeague;
  const resolveTeamId = buildTeamResolver(teams, {
    aliases: { ...(isBrasileiraoDefault ? TEAM_ALIASES : {}), ...(syncCfg.aliases || {}) },
    espnIdMap: syncCfg.espnTeamIdMap || (isBrasileiraoDefault ? ESPN_TEAM_ID_TO_CODE : {}),
    geIdMap: syncCfg.geTeamIdMap || (isBrasileiraoDefault ? GE_TEAM_ID_TO_CODE : {}),
  });

  console.log(`[INFO] Sincronizando estatísticas de ${comp.name || compCfg.compId} ${targetSeason}${opts.dryRun ? " (DRY-RUN)" : ""}...`);

  const sourcesUsed = [];
  let geSnapshot = null;
  let espnCore = { clubStats: {}, splitsById: {}, leaders: { goals: [], assists: [] } };

  if (syncCfg.gePageUrl) {
    try {
      geSnapshot = await fetchGeV2Snapshot(syncCfg.gePageUrl, resolveTeamId, console, {
        faseSlug: syncCfg.geFaseSlug || null,
      });
      if (geSnapshot) sourcesUsed.push("ge-globo-v2");
    } catch (err) {
      console.warn(`[WARN] Falha ao consultar ge.globo v2: ${err.message}`);
    }
  } else if (syncCfg.geTabelaUuid || isBrasileiraoDefault) {
    try {
      geSnapshot = await fetchGeSnapshot(targetSeason, resolveTeamId, console, {
        uuid: syncCfg.geTabelaUuid || null,
        faseSlug: syncCfg.geFaseSlug || null,
      });
      if (geSnapshot) sourcesUsed.push("ge-globo");
    } catch (err) {
      console.warn(`[WARN] Falha ao consultar ge.globo: ${err.message}`);
    }
  } else {
    console.log(`[INFO] ge.globo não configurado para ${compCfg.compId} (sync.gePageUrl/geTabelaUuid ausente).`);
  }

  let espnClubStats = {};
  // ESPN Core/Site base URLs hoje apontam exclusivamente para bra.1 (Série A).
  if (isBrasileiraoDefault) {
    try {
      espnCore = await fetchEspnCoreSnapshot(targetSeason, resolveTeamId, console);
      if (Object.keys(espnCore.clubStats).length || espnCore.leaders.goals.length) {
        sourcesUsed.push("espn-core");
      }
    } catch (err) {
      console.warn(`[WARN] Falha ao consultar ESPN Core API: ${err.message}`);
    }

    // Fallback para o comportamento antigo da ESPN site API apenas se ESPN Core não trouxe stats coletivas
    espnClubStats = espnCore.clubStats;
    if (!Object.keys(espnClubStats).length) {
      const fallbackStats = await fetchEspnClubStats(targetSeason, new Set(teams.map((t) => t.id)));
      if (Object.keys(fallbackStats).length) {
        espnClubStats = fallbackStats;
        sourcesUsed.push("espn");
      }
    }
  }

  let effectiveComp = targetSeason === compSeason ? comp : { ...comp, season: targetSeason, matches: [] };
  let compPatched = { patchedCount: 0, changed: false };
  if (targetSeason === compSeason && syncCfg.gePageUrl && geSnapshot?.roundMatches?.length) {
    compPatched = patchCompetitionMatchesFromGe(comp, geSnapshot.roundMatches, geSnapshot.round);
    if (compPatched.changed) {
      effectiveComp = compPatched.updatedComp;
      if (!opts.dryRun) {
        writeJsonAtomic(compCfg.compPath, effectiveComp);
        console.log(`[OK] ${path.relative(ROOT_DIR, compCfg.compPath)} atualizado (${compPatched.patchedCount} jogo(s), rodada ${effectiveComp.currentRound}).`);
      } else {
        console.log(`[DRY-RUN] Patch previsto em ${path.relative(ROOT_DIR, compCfg.compPath)}: ${compPatched.patchedCount} jogo(s).`);
      }
    }
  }
  const effectiveSource = sourcesUsed.length ? `derived-local+${sourcesUsed.join("+")}` : "derived-local";
  const payload = buildStatsPayload({
    competition: effectiveComp,
    teams,
    espnClubStats,
    espnSplits: espnCore.splitsById,
    geSnapshot,
    leaders: espnCore.leaders,
    source: effectiveSource,
    prevStats: targetSeason === compSeason ? prev : null,
  });

  // Validação de integridade: nunca sobrescrever com objeto quebrado ou vazio
  const clubCount = Object.keys(payload.clubs || {}).length;
  if (clubCount !== teams.length) {
    throw new Error(`Validação falhou: esperado ${teams.length} clubes no snapshot, obtido ${clubCount}. Abortando sem gravar.`);
  }
  const hasPrevRich = prev && Number(prev.season) === targetSeason && Object.values(prev.clubs || {}).some((c) => c.played > 0 || c.possessionPct != null);
  const hasNextRich = Object.values(payload.clubs || {}).some((c) => c.played > 0 || c.possessionPct != null);
  if (hasPrevRich && !hasNextRich && !sourcesUsed.length) {
    console.warn("[WARN] Fontes externas indisponíveis e snapshot atual contém dados reais. Mantendo arquivo local e Firestore intactos.");
    return;
  }

  const finalDoc = { competitionId: compCfg.compId, updatedAt: new Date().toISOString(), ...payload };
  const sampleId = Object.keys(payload.clubs).find((id) => payload.clubs[id].xgPerGame != null || payload.clubs[id].played > 0) || teams[0]?.id;
  const sampleClub = sampleId ? payload.clubs[sampleId] : null;

  if (opts.dryRun) {
    console.log(`[DRY-RUN] Snapshot validado (${clubCount} clubes, comp=${compCfg.compId}, source=${payload.source}, rodada=${payload.round}).`);
    console.log(`[DRY-RUN] Amostra (${sampleId}): ${JSON.stringify(sampleClub)}`);
    if (payload.leaders?.goals?.length) {
      console.log(`[DRY-RUN] Artilheiro líder: ${JSON.stringify(payload.leaders.goals[0])}`);
    }
    if (payload.leaders?.assists?.length) {
      console.log(`[DRY-RUN] Assistências líder: ${JSON.stringify(payload.leaders.assists[0])}`);
    }
    console.log(`[DRY-RUN] Destinos previstos: local=${path.relative(ROOT_DIR, outPath)} | firestore=${firestoreDoc}`);
    console.log(`[DRY-RUN] Nenhum arquivo local ou documento do Firestore (${firestoreDoc}) foi modificado.`);
    return;
  }

  if (targetSeason !== compSeason && !opts.forceSeason && outPath === defaultOutForComp) {
    console.warn(`[WARN] --season=${targetSeason} difere da temporada do projeto (${compSeason}). Use --dry-run, --out=arquivo.json ou --force-season para gravar.`);
    return;
  }

  const changed = comparableSnapshot(payload) !== comparableSnapshot(prev);
  if (!changed) {
    console.log(`[SKIP] Nenhum dado alterado em ${path.relative(ROOT_DIR, outPath)}.`);
    return;
  }

  // Escrita atômica local para evitar JSON truncado se o processo for interrompido
  writeJsonAtomic(outPath, finalDoc);
  console.log(`[OK] Snapshot salvo em ${path.relative(ROOT_DIR, outPath)} (${clubCount} clubes, source=${payload.source}, rodada=${payload.round}).`);

  try {
    const kickoffs = buildKickoffsMap(effectiveComp, geSnapshot?.roundMatches || []);
    const compId = effectiveComp?.id || compCfg.compId;
    await publishToFirestore(finalDoc, firestoreDoc, console, {
      kickoffsDoc: {
        path: `competitions/${compId}`,
        data: { season: targetSeason, updatedAt: finalDoc.updatedAt, kickoffs },
      },
    });
  } catch (err) {
    console.error(`[WARN] JSON local salvo, mas falha ao enviar para o Firestore: ${err.message}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`[ERROR] ${err.message}`);
    process.exit(1);
  });
}
