import { DEFAULT_SCORING, getMatchRegularGoals } from "./utils.js";
import { computeTeamRatings } from "./simulation.js";

export function evaluatePick(pick, match, scoringRules = DEFAULT_SCORING, multiplier = 1) {
  const off = getMatchRegularGoals(match);
  if (match.status !== "FINISHED" || off.home == null || off.away == null) return null;
  if (!pick || pick.home === "" || pick.away === "") return null;
  const pH = Number(pick.home);
  const pA = Number(pick.away);
  const oH = Number(off.home);
  const oA = Number(off.away);
  if (!Number.isInteger(pH) || !Number.isInteger(pA) || pH < 0 || pA < 0) return null;

  const mult = Number(multiplier) || 1;
  const rules = { ...DEFAULT_SCORING, ...scoringRules };

  if (pH === oH && pA === oA) {
    return { type: "cravada", label: "Cravada", points: rules.cravada * mult, multiplier: mult };
  }
  if (Math.sign(pH - pA) === Math.sign(oH - oA)) {
    return { type: "vencedor", label: oH === oA ? "Empate" : "Vencedor", points: rules.vencedor * mult, multiplier: mult };
  }
  return { type: "isolada", label: "Isolada", points: rules.isolada * mult, multiplier: mult };
}

export function getUserPicksForCompetition(user, competitionId) {
  if (!user) return {};
  if (!user.picksByCompetition) user.picksByCompetition = {};
  if (!user.picksByCompetition[competitionId]) user.picksByCompetition[competitionId] = {};
  return user.picksByCompetition[competitionId];
}

function compareScoreboardRows(a, b) {
  return (
    b.pts - a.pts ||
    b.cravadas - a.cravadas ||
    b.vencedores - a.vencedores ||
    a.isoladas - b.isoladas ||
    a.name.localeCompare(b.name, "pt-BR")
  );
}

function scoreUsersOnMatches(users, competition, targetMatches) {
  const compId = competition.id;
  const scoringRules = competition.rules?.scoring || DEFAULT_SCORING;
  const multByStage = competition.rules?.scoringMultiplierByStage || {};

  const rows = users.map((u) => {
    const picks = u.picksByCompetition?.[compId] || {};
    let pts = 0;
    let cravadas = 0;
    let vencedores = 0;
    let isoladas = 0;
    let totalPicks = 0;

    targetMatches.forEach((m) => {
      const p = picks[m.id];
      if (p && p.home !== "" && p.away !== "") totalPicks++;
      const res = evaluatePick(p, m, scoringRules, multByStage[m.stageId] ?? 1);
      if (!res) return;
      pts += res.points;
      if (res.type === "cravada") cravadas++;
      else if (res.type === "vencedor") vencedores++;
      else isoladas++;
    });

    const evaluated = cravadas + vencedores + isoladas;
    const mediaPts = evaluated > 0 ? Math.round((pts / evaluated) * 100) / 100 : 0;
    return { id: u.id, name: u.name, pts, cravadas, vencedores, isoladas, totalPicks, totalMatches: targetMatches.length, mediaPts };
  });

  return rows.sort(compareScoreboardRows);
}

export function computeUserScoreboard(users, competition, round = null) {
  const matches = competition.matches || [];
  const targetMatches = round == null ? matches : matches.filter((m) => m.round === round);
  return scoreUsersOnMatches(users, competition, targetMatches);
}

export function computeGlobalScoreboard(users, competitions = []) {
  const byUser = new Map(users.map((u) => [u.id, {
    id: u.id,
    name: u.name,
    pts: 0,
    cravadas: 0,
    vencedores: 0,
    isoladas: 0,
    totalPicks: 0,
    totalMatches: 0,
    byCompetition: {},
  }]));

  competitions.forEach((comp) => {
    const board = computeUserScoreboard(users, comp, null);
    board.forEach((row) => {
      const acc = byUser.get(row.id);
      if (!acc) return;
      acc.pts += row.pts;
      acc.cravadas += row.cravadas;
      acc.vencedores += row.vencedores;
      acc.isoladas += row.isoladas;
      acc.totalPicks += row.totalPicks;
      acc.totalMatches += row.totalMatches;
      acc.byCompetition[comp.id] = row.pts;
    });
  });

  const rows = [...byUser.values()].map((acc) => {
    const evaluated = acc.cravadas + acc.vencedores + acc.isoladas;
    return { ...acc, mediaPts: evaluated > 0 ? Math.round((acc.pts / evaluated) * 100) / 100 : 0 };
  });

  return rows.sort(compareScoreboardRows);
}

export function getRotatedTurnOrder(users, matchIndex) {
  if (!users.length) return [];
  const offset = ((matchIndex % users.length) + users.length) % users.length;
  return users.map((_, idx) => users[(offset + idx) % users.length]);
}

export function findDuplicatePicks(users, competitionId, matchId, home, away, excludeUserId) {
  if (home === "" || away === "") return [];
  const h = String(home);
  const a = String(away);
  return users.filter((u) => {
    if (u.id === excludeUserId) return false;
    const p = u.picksByCompetition?.[competitionId]?.[matchId];
    return p && String(p.home) === h && String(p.away) === a;
  });
}

const CHART_PALETTE = [
  "#bbce00",
  "#38bdf8",
  "#34d399",
  "#fb7185",
  "#f59e0b",
  "#a78bfa",
  "#2dd4bf",
  "#fb923c",
];

function getFinishedRounds(competition) {
  const set = new Set();
  (competition?.matches || []).forEach((m) => {
    const off = getMatchRegularGoals(m);
    if (m.status === "FINISHED" && off.home != null && off.away != null && m.round != null) {
      set.add(m.round);
    }
  });
  return [...set].sort((a, b) => a - b);
}

function sortMatchesChronologically(matches = []) {
  return matches
    .map((m, idx) => ({ m, idx }))
    .sort((x, y) => {
      const rDiff = (x.m.round ?? 0) - (y.m.round ?? 0);
      if (rDiff !== 0) return rDiff;
      const dX = x.m.date ? Date.parse(x.m.date) : NaN;
      const dY = y.m.date ? Date.parse(y.m.date) : NaN;
      if (!Number.isNaN(dX) && !Number.isNaN(dY) && dX !== dY) return dX - dY;
      return x.idx - y.idx;
    })
    .map((x) => x.m);
}

function isUpsetMatch(match, ratingsByStrength) {
  const off = getMatchRegularGoals(match);
  if (match.status !== "FINISHED" || off.home == null || off.away == null) return false;
  if (off.home === off.away) return false;
  const winnerId = off.home > off.away ? match.home : match.away;
  const loserId = off.home > off.away ? match.away : match.home;
  const winPow = ratingsByStrength[winnerId];
  const losePow = ratingsByStrength[loserId];
  return Boolean(winPow && losePow && winPow / losePow <= 0.82);
}

export function computeRankingDeltas(users, competition) {
  const finishedRounds = getFinishedRounds(competition);
  if (finishedRounds.length < 2) return {};
  const matches = competition.matches || [];
  const latest = finishedRounds[finishedRounds.length - 1];
  const prev = finishedRounds[finishedRounds.length - 2];
  const currBoard = scoreUsersOnMatches(users, competition, matches.filter((m) => (m.round ?? 0) <= latest));
  const prevBoard = scoreUsersOnMatches(users, competition, matches.filter((m) => (m.round ?? 0) <= prev));
  const prevPos = Object.fromEntries(prevBoard.map((r, i) => [r.id, i + 1]));
  const deltas = {};
  currBoard.forEach((r, i) => {
    const currPos = i + 1;
    deltas[r.id] = (prevPos[r.id] ?? currPos) - currPos;
  });
  return deltas;
}

export function computeRoundHighlights(users, competition, preferredRound = null) {
  const finishedRounds = getFinishedRounds(competition);
  const targetRound = (preferredRound != null && finishedRounds.includes(preferredRound))
    ? preferredRound
    : (finishedRounds[finishedRounds.length - 1] ?? null);

  let craque = null;
  let lanterna = null;
  if (targetRound != null) {
    const roundBoard = computeUserScoreboard(users, competition, targetRound)
      .filter((r) => r.cravadas + r.vencedores + r.isoladas > 0);
    if (roundBoard.length > 0) {
      craque = roundBoard[0];
      if (roundBoard.length >= 2) {
        const last = roundBoard[roundBoard.length - 1];
        if (last.id !== craque.id) lanterna = last;
      }
    }
  }

  const seasonBoard = computeUserScoreboard(users, competition, null);
  const byCravada = [...seasonBoard]
    .filter((r) => r.cravadas > 0)
    .sort((a, b) => b.cravadas - a.cravadas || b.pts - a.pts || a.name.localeCompare(b.name, "pt-BR"));
  const reiCravada = byCravada[0] || null;

  return { round: targetRound, craque, lanterna, reiCravada };
}

export function computeUserFormAndBadges(users, competition, options = {}) {
  const compId = competition.id;
  const scoringRules = competition.rules?.scoring || DEFAULT_SCORING;
  const multByStage = competition.rules?.scoringMultiplierByStage || {};
  const activeRound = options.activeRound ?? competition.currentRound ?? 1;
  const orderedMatches = sortMatchesChronologically(competition.matches || []);
  const roundMatches = orderedMatches.filter((m) => m.round === activeRound);

  // Calcula força dos times só quando há jogos suficientes para não marcar zebra falsa na 1ª rodada.
  const finishedCount = orderedMatches.filter((m) => m.status === "FINISHED").length;
  const model = finishedCount >= (competition.teamIds?.length || 20) * 1.5
    ? computeTeamRatings(competition, {}, { teamsById: options.teamsById || {} })
    : null;
  const ratingsByStrength = {};
  if (model) {
    Object.entries(model.ratings).forEach(([id, r]) => {
      ratingsByStrength[id] = r.att / r.def;
    });
  }

  const result = {};
  users.forEach((u) => {
    const picks = u.picksByCompetition?.[compId] || {};
    const evaluatedList = [];
    let cravadasTotal = 0;
    let curExactStreak = 0;
    let maxExactStreak = 0;
    let curPointStreak = 0;
    let maxPointStreak = 0;
    let hitZebra = false;

    orderedMatches.forEach((m) => {
      const ev = evaluatePick(picks[m.id], m, scoringRules, multByStage[m.stageId] ?? 1);
      if (!ev) return;
      evaluatedList.push(ev.type);
      if (ev.type === "cravada") {
        cravadasTotal++;
        curExactStreak++;
        maxExactStreak = Math.max(maxExactStreak, curExactStreak);
        curPointStreak++;
        maxPointStreak = Math.max(maxPointStreak, curPointStreak);
        if (model && isUpsetMatch(m, ratingsByStrength)) hitZebra = true;
      } else if (ev.type === "vencedor") {
        curExactStreak = 0;
        curPointStreak++;
        maxPointStreak = Math.max(maxPointStreak, curPointStreak);
        if (model && isUpsetMatch(m, ratingsByStrength)) hitZebra = true;
      } else {
        curExactStreak = 0;
        curPointStreak = 0;
      }
    });

    const badges = [];
    if (cravadasTotal >= 3 || maxExactStreak >= 2) {
      badges.push({
        id: "sniper",
        icon: "🎯",
        label: "Sniper",
        desc: maxExactStreak >= 2 ? `${maxExactStreak} cravadas seguidas` : `${cravadasTotal} cravadas na competição`,
      });
    }
    if (hitZebra) {
      badges.push({
        id: "zebra",
        icon: "🦓",
        label: "Zebra",
        desc: "Acertou vitória de equipe azarona",
      });
    }
    if (maxPointStreak >= 5) {
      badges.push({
        id: "invicto",
        icon: "🔥",
        label: "Invicto",
        desc: `${maxPointStreak} jogos seguidos pontuando`,
      });
    }
    if (roundMatches.length > 0 && roundMatches.every((m) => {
      const p = picks[m.id];
      return p && p.home !== "" && p.away !== "";
    })) {
      badges.push({
        id: "completo",
        icon: "⚡",
        label: "100%",
        desc: `Todos os ${roundMatches.length} palpites da ${activeRound}ª rodada preenchidos`,
      });
    }

    result[u.id] = {
      form: evaluatedList.slice(-5),
      badges,
    };
  });

  return result;
}

export function computeEvolutionSeries(users, competition) {
  const rounds = getFinishedRounds(competition);
  if (!rounds.length) return { rounds: [], series: [] };

  const compId = competition.id;
  const scoringRules = competition.rules?.scoring || DEFAULT_SCORING;
  const multByStage = competition.rules?.scoringMultiplierByStage || {};
  const matchesByRound = new Map();
  (competition.matches || []).forEach((m) => {
    if (m.round == null) return;
    if (!matchesByRound.has(m.round)) matchesByRound.set(m.round, []);
    matchesByRound.get(m.round).push(m);
  });

  const series = users.map((u, idx) => {
    const picks = u.picksByCompetition?.[compId] || {};
    let total = 0;
    const points = rounds.map((r) => {
      const list = matchesByRound.get(r) || [];
      list.forEach((m) => {
        const res = evaluatePick(picks[m.id], m, scoringRules, multByStage[m.stageId] ?? 1);
        if (res) total += res.points;
      });
      return total;
    });
    return {
      id: u.id,
      name: u.name,
      color: CHART_PALETTE[idx % CHART_PALETTE.length],
      points,
    };
  });

  return { rounds, series };
}

export function computeHeadToHead(userA, userB, competition, round = null) {
  if (!userA || !userB) {
    return { matches: [], summary: { aWins: 0, bWins: 0, ties: 0, aPts: 0, bPts: 0, aCravadas: 0, bCravadas: 0, diffs: 0 } };
  }
  const compId = competition.id;
  const scoringRules = competition.rules?.scoring || DEFAULT_SCORING;
  const multByStage = competition.rules?.scoringMultiplierByStage || {};
  const picksA = userA.picksByCompetition?.[compId] || {};
  const picksB = userB.picksByCompetition?.[compId] || {};
  const targetMatches = sortMatchesChronologically(
    round == null ? (competition.matches || []) : (competition.matches || []).filter((m) => m.round === round)
  );

  let aWins = 0;
  let bWins = 0;
  let ties = 0;
  let aPts = 0;
  let bPts = 0;
  let aCravadas = 0;
  let bCravadas = 0;
  let diffs = 0;

  const rows = targetMatches.map((m) => {
    const pA = picksA[m.id] && picksA[m.id].home !== "" && picksA[m.id].away !== "" ? picksA[m.id] : null;
    const pB = picksB[m.id] && picksB[m.id].home !== "" && picksB[m.id].away !== "" ? picksB[m.id] : null;
    if (pA && pB && (String(pA.home) !== String(pB.home) || String(pA.away) !== String(pB.away))) diffs++;
    else if ((pA && !pB) || (!pA && pB)) diffs++;

    const mult = multByStage[m.stageId] ?? 1;
    const evA = evaluatePick(pA, m, scoringRules, mult);
    const evB = evaluatePick(pB, m, scoringRules, mult);
    if (evA) { aPts += evA.points; if (evA.type === "cravada") aCravadas++; }
    if (evB) { bPts += evB.points; if (evB.type === "cravada") bCravadas++; }
    if (evA && evB) {
      if (evA.points > evB.points) aWins++;
      else if (evB.points > evA.points) bWins++;
      else ties++;
    }
    return { match: m, pickA: pA, pickB: pB, evA, evB };
  });

  return {
    matches: rows,
    summary: { aWins, bWins, ties, aPts, bPts, aCravadas, bCravadas, diffs },
  };
}

export function formatWhatsappSummary({ competition, activeRound, activeUser, rankingRows = [], highlights = null, teamsById = {} }) {
  const title = `🏆 *${competition.name} ${competition.season} — ${activeRound}ª Rodada*`;
  const roundMatches = (competition.matches || []).filter((m) => m.round === activeRound);
  const hasFinished = roundMatches.some((m) => m.status === "FINISHED");

  if (hasFinished && rankingRows.length) {
    const lines = [title, ""];
    lines.push("*Classificação do Bolão:*");
    rankingRows.slice(0, 5).forEach((r, idx) => {
      const medal = idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : `${idx + 1}º`;
      lines.push(`${medal} ${r.name} — *${r.pts} pts* (${r.cravadas}🎯 ${r.vencedores}✅)`);
    });
    if (highlights?.craque) {
      lines.push("", `👑 *Craque da ${highlights.round}ª:* ${highlights.craque.name} (${highlights.craque.pts} pts)`);
    }
    if (highlights?.lanterna) {
      lines.push(`🏮 *Lanterna da ${highlights.round}ª:* ${highlights.lanterna.name} (${highlights.lanterna.pts} pts)`);
    }
    return lines.join("\n");
  }

  const picks = activeUser?.picksByCompetition?.[competition.id] || {};
  const lines = [title, `🎯 *Palpites de ${activeUser?.name || "Participante"}:*`, ""];
  let filled = 0;
  roundMatches.forEach((m) => {
    const p = picks[m.id];
    const hName = teamsById[m.home]?.name || m.home;
    const aName = teamsById[m.away]?.name || m.away;
    if (p && p.home !== "" && p.away !== "") {
      filled++;
      lines.push(`• ${hName} ${p.home} × ${p.away} ${aName}`);
    } else {
      lines.push(`• ${hName} — × — ${aName}`);
    }
  });
  lines.push("", `📊 ${filled}/${roundMatches.length} jogos preenchidos`);
  return lines.join("\n");
}
