import { clamp, getMatchRegularGoals } from "./utils.js";
import { computeStandings, isMatchLocked } from "./league.js";

export function samplePoisson(lambda, rng = Math.random) {
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rng();
  } while (p > L && k < 12);
  return k - 1;
}

export function computeTeamRatings(competition, picks = {}, options = {}) {
  const homeAvg = options.homeAvg ?? 1.48;
  const awayAvg = options.awayAvg ?? 1.05;
  const avg = (homeAvg + awayAvg) / 2;
  const priorGames = options.priorGames ?? 6;
  const { table } = computeStandings(competition, picks, "all", options);
  const ratings = {};
  const extClubs = options.externalStats?.clubs || {};
  table.forEach((t) => {
    const j = t.j || 0;
    const ext = extClubs[t.id];
    const pAtt = Number.isFinite(ext?.priorAtt) ? ext.priorAtt : 1;
    const pDef = Number.isFinite(ext?.priorDef) ? ext.priorDef : 1;
    const att = clamp(((t.gp || 0) + priorGames * avg * pAtt) / (j + priorGames) / avg, 0.55, 1.65);
    const def = clamp(((t.gc || 0) + priorGames * avg * pDef) / (j + priorGames) / avg, 0.55, 1.65);
    ratings[t.id] = { att, def };
  });
  return { homeAvg, awayAvg, ratings };
}

export function simulateMatchScore(homeId, awayId, model, rng = Math.random) {
  const h = model.ratings[homeId] || { att: 1, def: 1 };
  const a = model.ratings[awayId] || { att: 1, def: 1 };
  const lamH = clamp(model.homeAvg * h.att * a.def, 0.25, 4.2);
  const lamA = clamp(model.awayAvg * a.att * h.def, 0.2, 3.6);
  return [samplePoisson(lamH, rng), samplePoisson(lamA, rng)];
}

// ponytail: 1.000 iterações síncronas (~40ms no V8); mover para Web Worker se subir para 10.000+.
export function runMonteCarlo(competition, picks = {}, iterations = 1000, zonesOrLibSlots = 6, rng = Math.random, options = {}) {
  const rules = competition?.rules || {};
  const pointsWin = rules.pointsWin ?? 3;
  const pointsDraw = rules.pointsDraw ?? 1;
  const model = computeTeamRatings(competition, picks, options);
  const base = computeStandings(competition, picks, "all", options);
  const n = base.table.length;
  const idxById = Object.fromEntries(base.table.map((t, i) => [t.id, i]));

  const zoneList = Array.isArray(zonesOrLibSlots) ? zonesOrLibSlots : [];
  const primaryZones = zoneList.filter((z) => z.id === "lib" || z.id === "pre");
  const knockoutZones = zoneList.filter((z) => /^(semi|qf|playoff|knockout|classif|g\d+)$/i.test(z.id || "") || z.rowClass === "zone-lib");
  const sulaZones = zoneList.filter((z) => z.id === "sula");
  const relZones = zoneList.filter((z) => z.rowClass === "zone-z4" || /^(z\d+|reb)/i.test(z.id || ""));

  const libSlots = typeof zonesOrLibSlots === "number"
    ? zonesOrLibSlots
    : (primaryZones.length
        ? Math.max(...primaryZones.map((z) => z.to))
        : (knockoutZones.length ? Math.max(...knockoutZones.map((z) => z.to)) : 0));
  const sulaEnd = typeof zonesOrLibSlots === "number"
    ? zonesOrLibSlots + 6
    : (sulaZones.length ? Math.max(...sulaZones.map((z) => z.to)) : 0);
  const z4From = rules.relegationStart ?? (
    typeof zonesOrLibSlots === "number"
      ? 17
      : (relZones.length ? Math.min(...relZones.map((z) => z.from)) : n + 1)
  );

  const openMatches = [];
  const isHybrid = competition?.type === "league_knockout";
  (competition?.matches || []).forEach((m) => {
    if (isHybrid && m.stageId && m.stageId !== "regular") return;
    const off = getMatchRegularGoals(m);
    const hasOfficial = isMatchLocked(m) && off.home != null && off.away != null;
    const p = picks[m.id];
    const hasSim = !hasOfficial && p && p.home !== "" && p.away !== "";
    if (hasOfficial || hasSim) return;
    const hi = idxById[m.home];
    const ai = idxById[m.away];
    if (hi != null && ai != null) openMatches.push([hi, ai, m.home, m.away]);
  });

  const titleC = new Int32Array(n);
  const libC = new Int32Array(n);
  const sulaC = new Int32Array(n);
  const z4C = new Int32Array(n);

  const pts = new Int16Array(n);
  const wins = new Int16Array(n);
  const gf = new Int16Array(n);
  const ga = new Int16Array(n);
  const order = Array.from({ length: n }, (_, i) => i);

  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < n; i++) {
      const t = base.table[i];
      pts[i] = t.pts;
      wins[i] = t.v;
      gf[i] = t.gp;
      ga[i] = t.gc;
      order[i] = i;
    }
    for (let k = 0; k < openMatches.length; k++) {
      const [hi, ai, hid, aid] = openMatches[k];
      const [hg, ag] = simulateMatchScore(hid, aid, model, rng);
      gf[hi] += hg; ga[hi] += ag;
      gf[ai] += ag; ga[ai] += hg;
      if (hg > ag) { pts[hi] += pointsWin; wins[hi] += 1; }
      else if (hg < ag) { pts[ai] += pointsWin; wins[ai] += 1; }
      else { pts[hi] += pointsDraw; pts[ai] += pointsDraw; }
    }
    order.sort((a, b) =>
      pts[b] - pts[a] ||
      wins[b] - wins[a] ||
      (gf[b] - ga[b]) - (gf[a] - ga[a]) ||
      gf[b] - gf[a] ||
      a - b
    );
    for (let pos = 0; pos < n; pos++) {
      const ti = order[pos];
      if (pos === 0) titleC[ti]++;
      if (pos < libSlots) libC[ti]++;
      else if (pos < sulaEnd) sulaC[ti]++;
      if (pos + 1 >= z4From) z4C[ti]++;
    }
  }

  const byTeam = {};
  for (let i = 0; i < n; i++) {
    byTeam[base.table[i].id] = {
      titlePct: Math.round((titleC[i] / iterations) * 1000) / 10,
      libPct: Math.round((libC[i] / iterations) * 1000) / 10,
      sulaPct: Math.round((sulaC[i] / iterations) * 1000) / 10,
      z4Pct: Math.round((z4C[i] / iterations) * 1000) / 10,
    };
  }
  return { iterations, byTeam };
}
