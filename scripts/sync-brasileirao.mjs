import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildHtml } from "./build.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
export function resolveDefaultCompPath(rootDir = ROOT_DIR) {
  const indexPath = path.resolve(rootDir, "data", "competitions", "index.json");
  if (fs.existsSync(indexPath)) {
    try {
      const idx = JSON.parse(fs.readFileSync(indexPath, "utf8"));
      const firstFile = idx?.competitions?.[0]?.file;
      if (firstFile) return path.resolve(rootDir, firstFile);
    } catch {
      // Fallback para o arquivo padrão se index.json estiver inválido
    }
  }
  return path.resolve(rootDir, "data", "competitions", "brasileirao-serie-a-2027.json");
}

const DEFAULT_COMP_PATH = resolveDefaultCompPath(ROOT_DIR);
const DEFAULT_TEAMS_PATH = path.resolve(ROOT_DIR, "data", "teams.json");
const DEFAULT_OUT = DEFAULT_COMP_PATH;

export const CANONICAL_TEAM_CODES = {
  "athletico paranaense": "CAP",
  "athletico pr": "CAP",
  "athletico": "CAP",
  "atletico paranaense": "CAP",
  "atletico mineiro": "CAM",
  "atletico mg": "CAM",
  "bahia": "BAH",
  "botafogo": "BOT",
  "bragantino": "RBB",
  "chapecoense": "CHA",
  "corinthians": "COR",
  "coritiba": "CFC",
  "cruzeiro": "CRU",
  "flamengo": "FLA",
  "fluminense": "FLU",
  "fortaleza": "FOR",
  "gremio": "GRE",
  "internacional": "INT",
  "juventude": "JUV",
  "mirassol": "MIR",
  "novorizontino": "NOV",
  "palmeiras": "PAL",
  "rb bragantino": "RBB",
  "red bull bragantino": "RBB",
  "remo": "REM",
  "santos": "SAN",
  "sao paulo": "SAO",
  "vasco": "VAS",
  "vasco da gama": "VAS",
  "vila nova": "VNO",
  "vitoria": "VIT",
};

export function normalizeTeamKey(raw) {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function makeTeamCode(team) {
  for (const candidate of [team.shortName, team.name]) {
    const key = normalizeTeamKey(candidate);
    if (!key) continue;
    if (CANONICAL_TEAM_CODES[key]) return CANONICAL_TEAM_CODES[key];
    const stripped = key
      .replace(/^(ec|fc|sc|cr|se|ac|fbpa|clube)\s+/g, "")
      .replace(/\s+(ec|fc|sc|saf|fbpa|rj|sp|mg|rs|pr|ba|ce|go)$/g, "")
      .trim();
    if (CANONICAL_TEAM_CODES[stripped]) return CANONICAL_TEAM_CODES[stripped];
  }
  if (team.tla && /^[A-Z0-9]{2,4}$/.test(team.tla)) return team.tla;
  const clean = normalizeTeamKey(team.shortName || team.name || "CLB");
  const parts = clean.split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1].slice(0, 2)).toUpperCase();
  }
  return clean.slice(0, 3).toUpperCase();
}

function normalizeStatus(rawStatus) {
  const s = String(rawStatus || "").toUpperCase();
  if (["FINISHED", "FT", "AET", "PEN"].includes(s)) return "FINISHED";
  if (["IN_PLAY", "LIVE", "PAUSED", "1H", "2H", "HT", "ET", "P"].includes(s)) return "LIVE";
  if (["POSTPONED", "PST", "SUSPENDED", "SUSP", "CANCELLED", "CANC", "ABD", "AWD", "WO"].includes(s)) return "POSTPONED";
  return "SCHEDULED";
}

function ensureUniqueCodes(teams) {
  const used = new Set();
  return teams.map((t) => {
    let code = t.id;
    let suffix = 2;
    while (used.has(code)) {
      code = `${t.id.slice(0, 2)}${suffix++}`;
    }
    used.add(code);
    return { ...t, id: code };
  });
}

function buildTeamLookup(teamSides) {
  const teamMap = new Map();
  for (const side of teamSides) {
    if (!side?.id || teamMap.has(side.id)) continue;
    teamMap.set(side.id, {
      apiId: side.id,
      id: makeTeamCode(side),
      name: side.shortName || side.name,
      basePos: teamMap.size + 1,
      j: 0, v: 0, e: 0, d: 0, gp: 0, gc: 0,
    });
  }
  const teams = ensureUniqueCodes([...teamMap.values()]);
  return { teams, idByApiId: new Map(teams.map((t) => [t.apiId, t.id])) };
}

/**
 * Normaliza resposta da API Football-Data.org (v4 /competitions/BSA/matches)
 */
export function normalizeFootballData(payload, season) {
  const rawMatches = Array.isArray(payload?.matches) ? payload.matches : [];
  if (!rawMatches.length) return null;

  const { teams, idByApiId } = buildTeamLookup(rawMatches.flatMap((m) => [m.homeTeam, m.awayTeam]));

  const matches = rawMatches.map((m) => {
    const status = normalizeStatus(m.status);
    const ft = m.score?.fullTime || {};
    const hasScore = status !== "SCHEDULED" && ft.home != null && ft.away != null;
    const round = Number(m.matchday) || 1;
    const home = idByApiId.get(m.homeTeam.id);
    const away = idByApiId.get(m.awayTeam.id);
    return {
      id: `${round}-${home}-${away}`,
      round,
      home,
      away,
      homeGoals: hasScore ? Number(ft.home) : null,
      awayGoals: hasScore ? Number(ft.away) : null,
      status,
      date: m.utcDate || null,
      venue: m.venue || "",
    };
  });

  return finalizeDataset(teams, matches, season, "football-data.org");
}

/**
 * Normaliza resposta da API-FOOTBALL (v3 /fixtures?league=71&season=YYYY)
 */
export function normalizeApiFootball(payload, season) {
  const rawFixtures = Array.isArray(payload?.response) ? payload.response : [];
  if (!rawFixtures.length) return null;

  const { teams, idByApiId } = buildTeamLookup(rawFixtures.flatMap((item) => [item.teams?.home, item.teams?.away]));

  const matches = rawFixtures.map((item) => {
    const status = normalizeStatus(item.fixture?.status?.short);
    const roundMatch = String(item.league?.round || "").match(/(\d+)/);
    const hg = item.goals?.home;
    const ag = item.goals?.away;
    const hasScore = status !== "SCHEDULED" && hg != null && ag != null;
    const round = roundMatch ? Number(roundMatch[1]) : 1;
    const home = idByApiId.get(item.teams.home.id);
    const away = idByApiId.get(item.teams.away.id);
    return {
      id: `${round}-${home}-${away}`,
      round,
      home,
      away,
      homeGoals: hasScore ? Number(hg) : null,
      awayGoals: hasScore ? Number(ag) : null,
      status,
      date: item.fixture?.date || null,
      venue: [item.fixture?.venue?.name, item.fixture?.venue?.city].filter(Boolean).join(", "),
    };
  });

  return finalizeDataset(teams, matches, season, "api-football");
}

/**
 * Normaliza resposta pública da ESPN (site.api.espn.com/.../soccer/bra.1/scoreboard).
 * Retorna um patch apenas com os jogos encontrados em existingComp (casados por mandante+visitante).
 */
export function normalizeEspnScoreboard(payload, existingComp, expectedSeason) {
  const apiYear = Number(payload?.season?.year);
  if (expectedSeason != null && apiYear !== Number(expectedSeason)) return null;
  const events = Array.isArray(payload?.events) ? payload.events : [];
  if (!events.length || !Array.isArray(existingComp?.matches)) return null;

  const byPair = new Map(existingComp.matches.map((m) => [`${m.home}-${m.away}`, m]));
  const matches = [];

  for (const ev of events) {
    const comp = ev?.competitions?.[0];
    const competitors = Array.isArray(comp?.competitors) ? comp.competitors : [];
    const homeSide = competitors.find((c) => c.homeAway === "home");
    const awaySide = competitors.find((c) => c.homeAway === "away");
    if (!homeSide?.team || !awaySide?.team) continue;

    const home = makeTeamCode({
      shortName: homeSide.team.shortDisplayName,
      name: homeSide.team.displayName,
      tla: homeSide.team.abbreviation,
    });
    const away = makeTeamCode({
      shortName: awaySide.team.shortDisplayName,
      name: awaySide.team.displayName,
      tla: awaySide.team.abbreviation,
    });
    const target = byPair.get(`${home}-${away}`);
    if (!target) continue;

    const stType = comp.status?.type || {};
    const stName = String(stType.name || "").toUpperCase();
    let status = "SCHEDULED";
    if (stName.includes("POSTPONED") || stName.includes("CANCELED") || stName.includes("SUSPENDED")) {
      status = "POSTPONED";
    } else if (stType.state === "post" || stType.completed) {
      status = "FINISHED";
    } else if (stType.state === "in") {
      status = "LIVE";
    }

    const hasScore = status !== "SCHEDULED" && homeSide.score != null && awaySide.score != null && homeSide.score !== "" && awaySide.score !== "";
    const venue = [comp.venue?.fullName, comp.venue?.address?.city].filter(Boolean).join(", ");

    matches.push({
      id: target.id,
      round: target.round,
      home,
      away,
      homeGoals: hasScore ? Number(homeSide.score) : null,
      awayGoals: hasScore ? Number(awaySide.score) : null,
      status,
      date: ev.date || target.date || null,
      venue: venue || target.venue || "",
    });
  }

  if (!matches.length) return null;
  return {
    season: apiYear,
    updatedAt: new Date().toISOString(),
    source: "espn",
    matches,
  };
}

export function applyEspnPatchToCompetition(existingComp, espnPatch) {
  const patchById = new Map((espnPatch?.matches || []).map((m) => [m.id, m]));
  const matches = (existingComp.matches || []).map((m) => {
    const p = patchById.get(m.id);
    if (!p) return m;
    return {
      ...m,
      status: p.status,
      date: p.date || m.date || null,
      venue: p.venue || m.venue || "",
      score: {
        ...m.score,
        regular: { home: p.homeGoals ?? null, away: p.awayGoals ?? null },
      },
    };
  });
  const openRound = matches.find((m) => m.status !== "FINISHED")?.round;
  const maxRound = matches.length ? Math.max(...matches.map((m) => m.round || 1)) : 38;
  return {
    ...existingComp,
    updatedAt: espnPatch.updatedAt,
    source: espnPatch.source,
    currentRound: openRound || maxRound,
    matches,
  };
}

export function crossCheckScores(primaryMatches = [], secondaryMatches = []) {
  const secById = new Map(secondaryMatches.map((m) => [m.id, m]));
  const mismatches = [];
  for (const m of primaryMatches) {
    if (m.status !== "FINISHED") continue;
    const s = secById.get(m.id);
    if (!s || s.status !== "FINISHED") continue;
    const pH = m.homeGoals ?? m.score?.regular?.home;
    const pA = m.awayGoals ?? m.score?.regular?.away;
    const sH = s.homeGoals ?? s.score?.regular?.home;
    const sA = s.awayGoals ?? s.score?.regular?.away;
    if (pH != null && pA != null && sH != null && sA != null && (Number(pH) !== Number(sH) || Number(pA) !== Number(sA))) {
      mismatches.push({ id: m.id, primary: `${pH}x${pA}`, secondary: `${sH}x${sA}` });
    }
  }
  return mismatches;
}

function finalizeDataset(rawTeams, matches, season, source) {
  const teams = rawTeams
    .map(({ apiId, ...rest }) => rest)
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"))
    .map((t, idx) => ({ ...t, basePos: idx + 1 }));

  matches.sort((a, b) => a.round - b.round || String(a.date).localeCompare(String(b.date)));

  const rounds = [...new Set(matches.map((m) => m.round))];
  const totalRounds = rounds.length ? Math.max(...rounds) : 38;
  const openRound = matches.find((m) => m.status !== "FINISHED")?.round;
  const currentRound = openRound || totalRounds;

  return {
    season: Number(season),
    league: "Brasileirão Série A",
    updatedAt: new Date().toISOString(),
    source,
    currentRound,
    totalRounds,
    teams,
    matches,
  };
}

export function validateDataset(data, existing, expectedSeason) {
  if (!data || !Array.isArray(data.teams) || !Array.isArray(data.matches)) {
    throw new Error("Payload normalizado inválido: teams/matches ausentes.");
  }
  if (Number(data.season) !== Number(expectedSeason)) {
    throw new Error(`Temporada divergente: esperado ${expectedSeason}, recebido ${data.season}.`);
  }
  if (existing?.season != null && Number(data.season) !== Number(existing.season)) {
    throw new Error(`Temporada divergente do arquivo atual: arquivo=${existing.season}, API=${data.season}.`);
  }
  if (data.teams.length !== 20) {
    throw new Error(`Quantidade de clubes inválida: esperado 20, recebido ${data.teams.length}.`);
  }
  if (Array.isArray(existing?.teamIds) && existing.teamIds.length === 20) {
    const expectedIds = new Set(existing.teamIds);
    const missing = data.teams.map((t) => t.id).filter((id) => !expectedIds.has(id));
    if (missing.length) {
      throw new Error(`Clubes divergentes da temporada ${existing.season}: ${missing.join(", ")}.`);
    }
  }
  if (
    existing &&
    Number(existing.season) === Number(data.season) &&
    Array.isArray(existing.matches) &&
    data.matches.length < existing.matches.length
  ) {
    throw new Error(`Resposta parcial bloqueada: ${data.matches.length} jogos vs ${existing.matches.length} já salvos.`);
  }
  return true;
}

export function hasCompetitionChanges(prevComp, nextComp) {
  if (!prevComp) return true;
  return (
    prevComp.currentRound !== nextComp.currentRound ||
    prevComp.source !== nextComp.source ||
    JSON.stringify(prevComp.matches || []) !== JSON.stringify(nextComp.matches || [])
  );
}

export function getCompletedRounds(comp) {
  const byRound = new Map();
  for (const m of comp?.matches || []) {
    if (m.round == null) continue;
    if (!byRound.has(m.round)) byRound.set(m.round, []);
    byRound.get(m.round).push(m);
  }
  return [...byRound.entries()]
    .filter(([, list]) => list.length > 0 && list.every((m) => m.status === "FINISHED"))
    .map(([round]) => Number(round))
    .sort((a, b) => a - b);
}

export function getNewlyCompletedRounds(prevComp, nextComp) {
  const prevDone = new Set(getCompletedRounds(prevComp));
  return getCompletedRounds(nextComp).filter((r) => !prevDone.has(r));
}

export async function fetchJsonWithRetry(url, { headers = {}, timeoutMs = 15000, retries = 2, allow404 = false } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(timeoutMs) });
      if (allow404 && res.status === 404) return null;
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`HTTP ${res.status} (${url})`);
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} (${url})`);
        err.noRetry = true;
        throw err;
      }
      return await res.json();
    } catch (err) {
      lastError = err;
      if (err?.noRetry || attempt >= retries) break;
      await new Promise((r) => setTimeout(r, 500 * Math.pow(3, attempt)));
    }
  }
  throw lastError;
}

async function fetchJson(url, headers, { allow404 = false } = {}) {
  return fetchJsonWithRetry(url, { headers, allow404 });
}

export function syncFallbackInHtml(rootDir = ROOT_DIR) {
  const dir = typeof rootDir === "string" ? rootDir : ROOT_DIR;
  if (fs.existsSync(path.join(dir, "src", "template.html")) && fs.existsSync(path.join(dir, "data", "teams.json"))) {
    return buildHtml({ rootDir: dir }).updated;
  }
  return false;
}

export function applySyncToCompetition(existingComp, apiDataset) {
  const prevById = new Map((existingComp.matches || []).map((m) => [m.id, m]));
  const matches = apiDataset.matches.map((m) => {
    const prev = prevById.get(m.id);
    return {
      id: m.id,
      competitionId: existingComp.id,
      stageId: prev?.stageId || existingComp.currentStageId || "regular",
      round: m.round,
      leg: prev?.leg ?? null,
      tieId: prev?.tieId ?? null,
      home: m.home,
      away: m.away,
      status: m.status,
      date: m.date || null,
      ...(!m.date && prev?.dateLabel ? { dateLabel: prev.dateLabel } : {}),
      venue: m.venue || prev?.venue || "",
      score: {
        regular: { home: m.homeGoals ?? null, away: m.awayGoals ?? null },
        extraTime: prev?.score?.extraTime ?? null,
        penalties: prev?.score?.penalties ?? null,
      },
    };
  });
  return {
    ...existingComp,
    updatedAt: apiDataset.updatedAt,
    source: apiDataset.source,
    currentRound: apiDataset.currentRound,
    matches,
  };
}

export async function syncBrasileirao({
  season,
  outPath = DEFAULT_OUT,
  rootDir = ROOT_DIR,
} = {}) {
  const fdToken = process.env.FOOTBALL_DATA_TOKEN;
  const afKey = process.env.API_FOOTBALL_KEY;

  const existingComp = fs.existsSync(outPath)
    ? JSON.parse(fs.readFileSync(outPath, "utf8"))
    : null;
  const existingTeams = fs.existsSync(DEFAULT_TEAMS_PATH)
    ? JSON.parse(fs.readFileSync(DEFAULT_TEAMS_PATH, "utf8"))
    : [];
  const effectiveSeason = season || process.env.SEASON || existingComp?.season || new Date().getFullYear();

  const providers = [];
  if (fdToken) {
    providers.push({
      name: "football-data.org",
      run: async () => {
        const payload = await fetchJson(
          `https://api.football-data.org/v4/competitions/BSA/matches?season=${effectiveSeason}`,
          { "X-Auth-Token": fdToken },
          { allow404: true }
        );
        return payload ? normalizeFootballData(payload, effectiveSeason) : null;
      },
    });
  }
  if (afKey) {
    providers.push({
      name: "api-football",
      run: async () => normalizeApiFootball(
        await fetchJson(`https://v3.football.api-sports.io/fixtures?league=71&season=${effectiveSeason}`, { "x-apisports-key": afKey }),
        effectiveSeason
      ),
    });
  }

  let data = null;
  let lastErr = null;
  for (const p of providers) {
    try {
      const candidate = await p.run();
      if (!candidate || !candidate.matches.length) continue;
      validateDataset(candidate, existingComp, effectiveSeason);
      data = candidate;
      break;
    } catch (err) {
      lastErr = err;
      console.warn(`[sync] Falha em ${p.name}: ${err.message}`);
    }
  }

  // 2ª fonte gratuita (sem chave): ESPN bra.1 para checagem cruzada ou fallback de rodada.
  let espnPatch = null;
  try {
    const espnPayload = await fetchJson("https://site.api.espn.com/apis/site/v2/sports/soccer/bra.1/scoreboard", {}, { allow404: true });
    if (espnPayload && existingComp) {
      espnPatch = normalizeEspnScoreboard(espnPayload, existingComp, effectiveSeason);
    }
  } catch (err) {
    console.warn(`[sync] Falha em espn: ${err.message}`);
  }

  let nextComp = null;
  if (data) {
    if (espnPatch) {
      const mismatches = crossCheckScores(data.matches, espnPatch.matches);
      if (mismatches.length) {
        console.warn(`[sync] DIVERGÊNCIA ${data.source} vs espn: ${JSON.stringify(mismatches)}`);
      } else {
        console.log(`[sync] Checagem cruzada OK (${data.source} + espn, ${espnPatch.matches.length} jogos na rodada).`);
      }
    }
    nextComp = existingComp ? applySyncToCompetition(existingComp, data) : data;
  } else if (espnPatch && existingComp) {
    console.log(`[sync] Usando fallback ESPN (${espnPatch.matches.length} jogos da rodada ${effectiveSeason}).`);
    nextComp = applyEspnPatchToCompetition(existingComp, espnPatch);
    data = { season: effectiveSeason, source: "espn", matches: nextComp.matches };
  } else {
    if (lastErr) throw lastErr;
    console.log(`Sem jogos publicados ainda para a temporada ${effectiveSeason}. Mantendo ${outPath} inalterado.`);
    return { updated: false, reason: "empty-season" };
  }

  if (!hasCompetitionChanges(existingComp, nextComp)) {
    console.log(`Sem alterações nos jogos (${effectiveSeason}, ${data.source}). Mantendo ${outPath} inalterado.`);
    return { updated: false, reason: "no-changes", data: existingComp };
  }
  const newlyCompleted = getNewlyCompletedRounds(existingComp, nextComp);
  if (newlyCompleted.length && process.env.GITHUB_OUTPUT) {
    const releaseRound = newlyCompleted[newlyCompleted.length - 1];
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `release_round=${releaseRound}\ncompleted_rounds=${newlyCompleted.join(",")}\n`,
      "utf8"
    );
  }
  fs.writeFileSync(outPath, `${JSON.stringify(nextComp, null, 2)}\n`, "utf8");
  const htmlUpdated = syncFallbackInHtml(rootDir);
  console.log(`Atualizado ${outPath}${htmlUpdated ? " e index.html" : ""}: temporada ${data.season}, ${data.matches.length} jogos (${data.source}), catálogo=${existingTeams.length} times${newlyCompleted.length ? `, rodada(s) concluída(s)=${newlyCompleted.join(",")}` : ""}.`);
  return { updated: true, htmlUpdated, newlyCompleted, data: nextComp };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--fallback-only")) {
    const changed = syncFallbackInHtml(ROOT_DIR);
    console.log(changed ? "index.html sincronizado." : "index.html já está sincronizado.");
  } else {
    syncBrasileirao().catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
  }
}
