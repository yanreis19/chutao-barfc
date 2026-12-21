import { clamp, resolveBroadcastClubColor } from "../domain/utils.js";
import { computeStandings } from "../domain/league.js";
import { computeTeamRatings } from "../domain/simulation.js";

export function computeBolaoPositionSeries(evolution) {
  const rounds = evolution?.rounds || [];
  const series = evolution?.series || [];
  if (!rounds.length || !series.length) return { rounds: [], series: [] };

  const positionsById = Object.fromEntries(series.map((s) => [s.id, []]));
  rounds.forEach((_, rIdx) => {
    const ranked = series
      .map((s) => ({ id: s.id, name: s.name, pts: s.points[rIdx] ?? 0 }))
      .sort((a, b) => b.pts - a.pts || a.name.localeCompare(b.name, "pt-BR"));
    ranked.forEach((item, posIdx) => {
      positionsById[item.id].push(posIdx + 1);
    });
  });

  return {
    rounds,
    series: series.map((s) => ({ ...s, positions: positionsById[s.id] })),
  };
}

function scoreFormPct(form = []) {
  if (!form.length) return 50;
  const pts = form.reduce((acc, r) => acc + (r === "V" ? 3 : r === "E" ? 1 : 0), 0);
  return Math.round((pts / (form.length * 3)) * 100);
}

export function computeClubRadarMetrics(homeId, awayId, competition, picks = {}, teamsById = {}, stats = null) {
  const { table } = computeStandings(competition, picks, "all", { teamsById });
  const model = computeTeamRatings(competition, picks, { teamsById, externalStats: stats });
  const rowById = Object.fromEntries(table.map((t) => [t.id, t]));
  const extClubs = stats?.clubs || {};
  const hasReal = (id) => typeof extClubs[id]?.possessionPct === "number" || typeof extClubs[id]?.shotsPerGame === "number";
  const isRealMode = hasReal(homeId) && hasReal(awayId);

  const buildFor = (id, isHome) => {
    const row = rowById[id] || { id, name: teamsById[id]?.name || id, aprov: 50, form: [], j: 0 };
    const r = model.ratings[id] || { att: 1, def: 1 };
    const ext = extClubs[id] || {};
    const attack = Math.round(clamp(((r.att - 0.55) / 1.1) * 100, 10, 100));
    // Menor taxa de gols sofridos = melhor defesa
    const defense = Math.round(clamp(((1.65 - r.def) / 1.1) * 100, 10, 100));
    const aprov = row.j > 0 ? Math.round(clamp(row.aprov, 0, 100)) : 50;
    const form = scoreFormPct(row.form);
    const powerRaw = (r.att / r.def) * (isHome ? 1.12 : 0.96);
    const power = Math.round(clamp(((powerRaw - 0.45) / 1.6) * 100, 12, 100));
    const poss = typeof ext.possessionPct === "number" ? Math.round(clamp(ext.possessionPct, 0, 100)) : aprov;
    const shots = typeof ext.shotsPerGame === "number" ? Math.round(clamp((ext.shotsPerGame / 20) * 100, 0, 100)) : power;
    return {
      id,
      name: row.name || teamsById[id]?.name || id,
      color: teamsById[id]?.color || (isHome ? "#bbce00" : "#38bdf8"),
      values: isRealMode ? [attack, defense, poss, shots, form] : [attack, defense, aprov, power, form],
    };
  };

  return {
    mode: isRealMode ? "real" : "simulated",
    indicators: isRealMode
      ? [
          { name: "Ataque", max: 100 },
          { name: "Defesa", max: 100 },
          { name: "Posse %", max: 100 },
          { name: "Chutes/Jogo", max: 100 },
          { name: "Forma Ú5", max: 100 },
        ]
      : [
          { name: "Ataque", max: 100 },
          { name: "Defesa", max: 100 },
          { name: "Aprov. %", max: 100 },
          { name: "Força/Mando", max: 100 },
          { name: "Forma Ú5", max: 100 },
        ],
    home: buildFor(homeId, true),
    away: buildFor(awayId, false),
  };
}

export function computeTopProbBars(probs, table = [], mode = "title", limit = 8, isDark = true) {
  if (!probs?.byTeam || !table.length) return [];
  const key = mode === "z4" ? "z4Pct" : mode === "lib" ? "libPct" : "titlePct";
  const fallback = mode === "z4" ? "#fb7185" : mode === "lib" ? "#38bdf8" : "#f59e0b";
  return table
    .map((t) => ({
      id: t.id,
      name: t.name,
      value: Number(probs.byTeam[t.id]?.[key] ?? 0),
      color: resolveBroadcastClubColor(t.color, isDark, fallback),
    }))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, "pt-BR"))
    .slice(0, limit);
}
