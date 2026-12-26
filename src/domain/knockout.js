import { getMatchRegularGoals } from "./utils.js";

/**
 * Resolve o classificado de um confronto de mata-mata (jogo único ou ida/volta).
 * Suporta placar de tempo normal, prorrogação e pênaltis.
 */
export function resolveTieWinner(matches, picks = {}) {
  if (!Array.isArray(matches) || !matches.length) return null;
  const first = matches[0];
  const teamA = first.home;
  const teamB = first.away;
  if (!teamA || !teamB) return null;

  let goalsA = 0;
  let goalsB = 0;
  let penA = 0;
  let penB = 0;
  let hasPenalties = false;
  let decidedMatches = 0;

  for (const m of matches) {
    const off = getMatchRegularGoals(m);
    const p = picks[m.id];
    const hasOfficial = m.status === "FINISHED" && off.home != null && off.away != null;
    const rawH = hasOfficial ? off.home : p?.home;
    const rawA = hasOfficial ? off.away : p?.away;
    if (rawH == null || rawA == null || rawH === "" || rawA === "") return null;

    const hg = Number(rawH);
    const ag = Number(rawA);
    if (!Number.isFinite(hg) || !Number.isFinite(ag) || hg < 0 || ag < 0) return null;
    const et = hasOfficial ? m.score?.extraTime : null;
    const totalH = hg + (Number.isFinite(Number(et?.home)) ? Number(et.home) : 0);
    const totalA = ag + (Number.isFinite(Number(et?.away)) ? Number(et.away) : 0);

    if (m.home === teamA) { goalsA += totalH; goalsB += totalA; }
    else { goalsB += totalH; goalsA += totalA; }

    const pen = hasOfficial ? m.score?.penalties : p?.penalties;
    if (pen && pen.home != null && pen.away != null && pen.home !== "" && pen.away !== "") {
      const pH = Number(pen.home);
      const pA = Number(pen.away);
      if (Number.isFinite(pH) && Number.isFinite(pA) && pH >= 0 && pA >= 0) {
        hasPenalties = true;
        if (m.home === teamA) { penA += pH; penB += pA; }
        else { penB += pH; penA += pA; }
      }
    }
    decidedMatches++;
  }

  if (decidedMatches !== matches.length) return null;
  if (goalsA > goalsB) return { winner: teamA, aggregate: { [teamA]: goalsA, [teamB]: goalsB }, decidedBy: "aggregate" };
  if (goalsB > goalsA) return { winner: teamB, aggregate: { [teamA]: goalsA, [teamB]: goalsB }, decidedBy: "aggregate" };
  if (hasPenalties && penA !== penB) {
    return {
      winner: penA > penB ? teamA : teamB,
      aggregate: { [teamA]: goalsA, [teamB]: goalsB },
      penalties: { [teamA]: penA, [teamB]: penB },
      decidedBy: "penalties",
    };
  }
  return { winner: null, aggregate: { [teamA]: goalsA, [teamB]: goalsB }, decidedBy: "pending-penalties" };
}

export function buildKnockoutTies(matches = [], stageId = null, picks = {}) {
  const byTie = new Map();
  matches.forEach((m) => {
    if (stageId && m.stageId !== stageId) return;
    const key = m.tieId || m.id;
    if (!byTie.has(key)) byTie.set(key, []);
    byTie.get(key).push(m);
  });
  return [...byTie.entries()].map(([tieId, tieMatches]) => ({
    tieId,
    stageId: tieMatches[0].stageId,
    matches: tieMatches.sort((a, b) => (a.leg || 1) - (b.leg || 1)),
    result: resolveTieWinner(tieMatches, picks),
  }));
}
