import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeTeamCode } from "./sync-brasileirao.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const DEFAULT_COMP_PATH = path.resolve(ROOT_DIR, "data", "competitions", "brasileirao-serie-a-2027.json");
const DEFAULT_TEAMS_PATH = path.resolve(ROOT_DIR, "data", "teams.json");
const DEFAULT_OUT_PATH = path.resolve(ROOT_DIR, "data", "stats.json");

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

function pickStat(statsArr, name) {
  const found = (statsArr || []).find((s) => s?.name === name);
  const val = Number(found?.displayValue);
  return Number.isFinite(val) ? val : null;
}

// ponytail: ESPN summary é best-effort (1 request por jogo encerrado da rodada ativa); se mudar o schema, cai no derived-local.
export async function fetchEspnClubStats(expectedSeason, knownIds = new Set()) {
  const acc = {};
  try {
    const res = await fetch("https://site.api.espn.com/apis/site/v2/sports/soccer/bra.1/scoreboard", {
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return acc;
    const sb = await res.json();
    if (Number(sb?.season?.year) !== Number(expectedSeason)) return acc;

    const events = (sb.events || []).filter((e) => e?.competitions?.[0]?.status?.type?.completed);
    for (const ev of events.slice(0, 10)) {
      const sRes = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/bra.1/summary?event=${encodeURIComponent(ev.id)}`, {
        signal: AbortSignal.timeout(10000),
      });
      if (!sRes.ok) continue;
      const summary = await sRes.json();
      for (const teamBlock of summary?.boxscore?.teams || []) {
        const code = makeTeamCode({
          shortName: teamBlock?.team?.shortDisplayName,
          name: teamBlock?.team?.displayName,
          tla: teamBlock?.team?.abbreviation,
        });
        if (!knownIds.has(code)) continue;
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
      possessionPct: Math.round((t.poss / t.n) * 10) / 10,
      shotsPerGame: Math.round((t.shots / t.n) * 10) / 10,
      shotsOnTargetPerGame: Math.round((t.sot / t.n) * 10) / 10,
      yellowCards: t.yellow,
      redCards: t.red,
    };
  }
  return out;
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

export function buildStatsPayload({ competition, teams = [], espnClubStats = {}, prevStats = null, nowMs = Date.now() }) {
  const teamIds = teams.map((t) => t.id);
  const { clubs, h2h } = computeDerivedStats(competition, teamIds);
  const lockedMatchIds = computeLockedMatchIds(competition, nowMs);
  let hasEspn = false;
  for (const [id, club] of Object.entries(clubs)) {
    const ext = espnClubStats[id] || prevStats?.clubs?.[id];
    if (!ext) continue;
    for (const k of ["possessionPct", "shotsPerGame", "shotsOnTargetPerGame", "yellowCards", "redCards", "priorAtt", "priorDef"]) {
      if (typeof ext[k] === "number" && Number.isFinite(ext[k])) {
        club[k] = ext[k];
        if (k === "possessionPct" || k === "shotsPerGame") hasEspn = true;
      }
    }
  }
  return {
    season: competition?.season || 2027,
    source: hasEspn ? "derived-local+espn" : "derived-local",
    lockedMatchIds,
    clubs,
    h2h,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const comp = JSON.parse(fs.readFileSync(DEFAULT_COMP_PATH, "utf8"));
  const teams = JSON.parse(fs.readFileSync(DEFAULT_TEAMS_PATH, "utf8"));
  const prev = fs.existsSync(DEFAULT_OUT_PATH) ? JSON.parse(fs.readFileSync(DEFAULT_OUT_PATH, "utf8")) : null;
  const espnClubStats = await fetchEspnClubStats(comp.season || 2027, new Set(teams.map((t) => t.id)));
  const payload = buildStatsPayload({ competition: comp, teams, espnClubStats, prevStats: prev });
  const compareNext = JSON.stringify(payload);
  const comparePrev = prev ? JSON.stringify({ season: prev.season, source: prev.source, lockedMatchIds: prev.lockedMatchIds || [], clubs: prev.clubs, h2h: prev.h2h }) : null;
  if (compareNext === comparePrev) {
    console.log("[sync-stats] Sem alterações em data/stats.json.");
  } else {
    const finalDoc = { updatedAt: new Date().toISOString(), ...payload };
    fs.writeFileSync(DEFAULT_OUT_PATH, `${JSON.stringify(finalDoc, null, 2)}\n`, "utf8");
    console.log(`[sync-stats] Atualizado data/stats.json (${payload.source}, ${Object.keys(payload.clubs).length} clubes).`);
  }
}
