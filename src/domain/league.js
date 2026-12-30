import { getMatchRegularGoals } from "./utils.js";

export function isMatchLocked(m, nowMs = Date.now()) {
  if (m.status === "FINISHED" || m.status === "LIVE") return true;
  if (m.status === "SCHEDULED" && m.date) {
    const ts = Date.parse(m.date);
    if (!Number.isNaN(ts) && nowMs >= ts) return true;
  }
  return false;
}

export function getMatchScore(m, picks = {}) {
  const official = getMatchRegularGoals(m);
  if (isMatchLocked(m) && official.home != null && official.away != null) {
    return { home: String(official.home), away: String(official.away), isSimulated: false };
  }
  const p = picks[m.id];
  if (p && (p.home !== "" || p.away !== "")) {
    return { home: p.home ?? "", away: p.away ?? "", isSimulated: true };
  }
  return { home: "", away: "", isSimulated: false };
}

export function resolveCompetitionTeams(competition, teamsById = {}) {
  const list = Array.isArray(competition?.teamIds)
    ? competition.teamIds.map((id, idx) => {
        const base = teamsById[id] || { id, name: id, kind: "club", logo: "", color: "#334155" };
        const st = competition.baseStats?.[id] || {};
        return {
          ...base,
          basePos: idx + 1,
          j: st.j || 0,
          v: st.v || 0,
          e: st.e || 0,
          d: st.d || 0,
          gp: st.gp || 0,
          gc: st.gc || 0,
          ...(st.tag ? { tag: st.tag } : {}),
        };
      })
    : [];
  return list;
}

export function getActiveZones(competition, presetKey = null) {
  const rules = competition?.rules || {};
  if (presetKey && rules.zonePresets?.[presetKey]) return rules.zonePresets[presetKey];
  if (rules.defaultZonePreset && rules.zonePresets?.[rules.defaultZonePreset]) {
    return rules.zonePresets[rules.defaultZonePreset];
  }
  return Array.isArray(rules.zones) ? rules.zones : [];
}

export function getRelegationLabel(competition, totalTeams = 0) {
  const rules = competition?.rules || {};
  if (rules.relegationLabel) return rules.relegationLabel;
  if (rules.relegationStart && totalTeams >= rules.relegationStart) {
    return `Z-${totalTeams - rules.relegationStart + 1}`;
  }
  return "Z-4";
}

export function zoneClass(pos, zonesOrLibSlots = []) {
  if (typeof zonesOrLibSlots === "number") {
    const libSlots = zonesOrLibSlots;
    const direct = libSlots - 2;
    const sulaEnd = libSlots + 6;
    if (pos <= direct) return "zone-lib";
    if (pos <= libSlots) return "zone-pre";
    if (pos <= sulaEnd) return "zone-sula";
    if (pos >= 17) return "zone-z4";
    return "";
  }
  const hit = (zonesOrLibSlots || []).find((z) => pos >= z.from && pos <= z.to);
  return hit?.rowClass || "";
}

export function computeMathTags(matches, table, picks = {}, rules = {}) {
  const pointsWin = rules.pointsWin ?? 3;
  const relegationStart = rules.relegationStart ?? null;
  const remaining = {};
  table.forEach((t) => { remaining[t.id] = 0; });

  matches.forEach((m) => {
    const off = getMatchRegularGoals(m);
    const hasOfficial = isMatchLocked(m) && off.home != null && off.away != null;
    const p = picks[m.id];
    const hasSim = !hasOfficial && p && p.home !== "" && p.away !== "";
    if (hasOfficial || hasSim) return;
    if (remaining[m.home] != null) remaining[m.home] += 1;
    if (remaining[m.away] != null) remaining[m.away] += 1;
  });

  const maxPtsById = Object.fromEntries(table.map((t) => [t.id, t.pts + (remaining[t.id] || 0) * pointsWin]));
  const leader = table[0];
  const leaderIsChamp = Boolean(
    leader &&
    leader.j > 0 &&
    table.length >= 2 &&
    table.slice(1).every((t) => leader.pts > maxPtsById[t.id])
  );
  const safeIdx = relegationStart && relegationStart >= 2 ? relegationStart - 2 : -1;
  const safeLine = safeIdx >= 0 && table.length > safeIdx ? table[safeIdx].pts : -1;

  table.forEach((t, idx) => {
    if (t.tag === "C" || t.tag === "R") return;
    if (idx === 0 && leaderIsChamp) t.tag = "C";
    else if (t.j > 0 && safeLine >= 0 && maxPtsById[t.id] < safeLine) t.tag = "R";
  });
}

function compareByRule(key, a, b) {
  if (key === "pts") return b.pts - a.pts;
  if (key === "wins") return b.v - a.v;
  if (key === "gd") return b.sg - a.sg;
  if (key === "gf") return b.gp - a.gp;
  return 0;
}

export function computeStandings(competition, picks = {}, view = "all", options = {}) {
  const rules = competition?.rules || {};
  const pointsWin = rules.pointsWin ?? 3;
  const pointsDraw = rules.pointsDraw ?? 1;
  const tieBreakers = Array.isArray(rules.tieBreakers) && rules.tieBreakers.length
    ? rules.tieBreakers
    : ["pts", "wins", "gd", "gf", "h2h"];
  const splitRound = rules.turnSplitRound ?? null;
  const stageId = options.stageId || null;

  const baseTeams = options.teams || resolveCompetitionTeams(competition, options.teamsById || {});
  const useBase = view === "all" && !stageId;

  const table = baseTeams.map((t) => ({
    ...t,
    j: useBase ? (t.j || 0) : 0,
    v: useBase ? (t.v || 0) : 0,
    e: useBase ? (t.e || 0) : 0,
    d: useBase ? (t.d || 0) : 0,
    gp: useBase ? (t.gp || 0) : 0,
    gc: useBase ? (t.gc || 0) : 0,
    playedSim: false,
    form: [],
  }));
  const map = Object.fromEntries(table.map((t) => [t.id, t]));
  const scopedMatches = (competition?.matches || []).filter((m) => !stageId || m.stageId === stageId);
  let countedMatches = 0;
  let simulatedRoundMatches = 0;
  const countedResults = [];

  scopedMatches.forEach((m, idx) => {
    if (!m.home || !m.away) return;
    if (splitRound) {
      if (view === "turno1" && m.round > splitRound) return;
      if (view === "turno2" && m.round <= splitRound) return;
    }

    const official = getMatchRegularGoals(m);
    const lockedOfficial = isMatchLocked(m) && official.home != null && official.away != null;
    const p = picks[m.id];
    const rawHome = lockedOfficial ? official.home : (p?.home ?? "");
    const rawAway = lockedOfficial ? official.away : (p?.away ?? "");
    if (rawHome === "" || rawAway === "") return;

    const hg = Number(rawHome);
    const ag = Number(rawAway);
    if (!Number.isInteger(hg) || !Number.isInteger(ag) || hg < 0 || ag < 0) return;

    countedMatches++;
    if (!lockedOfficial && p) simulatedRoundMatches++;

    const h = map[m.home];
    const a = map[m.away];
    if (!h || !a) return;

    countedResults.push({ home: m.home, away: m.away, hg, ag, round: m.round || 0, idx });

    if (view !== "away") {
      h.j += 1;
      h.gp += hg; h.gc += ag;
      if (!lockedOfficial && p) h.playedSim = true;
      if (hg > ag) h.v += 1;
      else if (hg < ag) h.d += 1;
      else h.e += 1;
    }
    if (view !== "home") {
      a.j += 1;
      a.gp += ag; a.gc += hg;
      if (!lockedOfficial && p) a.playedSim = true;
      if (ag > hg) a.v += 1;
      else if (ag < hg) a.d += 1;
      else a.e += 1;
    }
  });

  countedResults.sort((x, y) => x.round - y.round || x.idx - y.idx);
  countedResults.forEach((r) => {
    if (view !== "away") map[r.home].form.push(r.hg > r.ag ? "V" : r.hg < r.ag ? "D" : "E");
    if (view !== "home") map[r.away].form.push(r.ag > r.hg ? "V" : r.ag < r.hg ? "D" : "E");
  });

  table.forEach((t) => {
    t.pts = t.v * pointsWin + t.e * pointsDraw;
    t.sg = t.gp - t.gc;
    t.aprov = t.j > 0 ? Math.round((t.pts / (t.j * pointsWin)) * 1000) / 10 : 0;
    t.form = t.form.slice(-5);
  });

  const nonH2hKeys = tieBreakers.filter((k) => k !== "h2h");
  table.sort((a, b) => {
    for (const k of nonH2hKeys) {
      const diff = compareByRule(k, a, b);
      if (diff !== 0) return diff;
    }
    return a.basePos - b.basePos;
  });

  // ponytail: confronto direto aplicado quando exatamente 2 clubes empatam nos critérios primários;
  // mini-tabela (3+ clubes) e cartões entram quando fonte de dados incluir cartões.
  if (tieBreakers.includes("h2h")) {
    for (let i = 0; i < table.length; ) {
      let j = i + 1;
      while (j < table.length && nonH2hKeys.every((k) => compareByRule(k, table[i], table[j]) === 0)) {
        j++;
      }
      if (j - i === 2) {
        const a = table[i];
        const b = table[i + 1];
        let aPts = 0, bPts = 0, aSg = 0, bSg = 0;
        for (const r of countedResults) {
          if (r.home === a.id && r.away === b.id) {
            aSg += r.hg - r.ag; bSg += r.ag - r.hg;
            if (r.hg > r.ag) aPts += pointsWin; else if (r.hg < r.ag) bPts += pointsWin; else { aPts += pointsDraw; bPts += pointsDraw; }
          } else if (r.home === b.id && r.away === a.id) {
            bSg += r.hg - r.ag; aSg += r.ag - r.hg;
            if (r.hg > r.ag) bPts += pointsWin; else if (r.hg < r.ag) aPts += pointsWin; else { aPts += pointsDraw; bPts += pointsDraw; }
          }
        }
        if (bPts > aPts || (bPts === aPts && bSg > aSg)) {
          table[i] = b;
          table[i + 1] = a;
        }
      }
      i = j;
    }
  }

  const isLeagueStage = !competition?.type || competition.type === "league" || competition.type === "league_knockout";
  if (view === "all" && isLeagueStage && (!stageId || stageId === "regular")) {
    computeMathTags(scopedMatches, table, picks, rules);
  }

  return { table, countedMatches, simulatedRoundMatches };
}
