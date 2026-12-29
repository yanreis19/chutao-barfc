export function prefersReducedMotion() {
  try {
    return Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}

export function runViewTransition(updateFn) {
  const doc = globalThis.document;
  if (typeof updateFn !== "function") return;
  if (prefersReducedMotion() || typeof doc?.startViewTransition !== "function") {
    updateFn();
    return;
  }
  try {
    doc.startViewTransition(() => updateFn());
  } catch {
    updateFn();
  }
}

export function animateStandingsReorder(renderFn, tbodyId = "standings-body") {
  const doc = globalThis.document;
  const tbody = doc?.getElementById?.(tbodyId);
  const canAnimate = Boolean(tbody?.querySelectorAll && !prefersReducedMotion());

  const prevState = new Map();
  if (canAnimate) {
    tbody.querySelectorAll("tr[data-team-id]").forEach((row, idx) => {
      const rect = row.getBoundingClientRect?.();
      prevState.set(row.dataset.teamId, { top: rect?.top ?? 0, idx });
    });
  }

  renderFn();

  if (!canAnimate || !prevState.size) return;
  const nextRows = tbody.querySelectorAll("tr[data-team-id]");
  const raf = typeof globalThis.requestAnimationFrame === "function"
    ? globalThis.requestAnimationFrame
    : (cb) => cb();

  // Passagem 1: lê todas as posições finais (sem intercalar escrita/reflow)
  const moves = [];
  nextRows.forEach((row, idx) => {
    const prev = prevState.get(row.dataset.teamId);
    if (!prev) return;
    const rect = row.getBoundingClientRect?.();
    const deltaY = prev.top - (rect?.top ?? 0);
    moves.push({ row, idx, prevIdx: prev.idx, deltaY });
  });

  // Passagem 2: aplica classes e transform inicial
  const animated = [];
  for (const m of moves) {
    if (m.prevIdx > m.idx) m.row.classList?.add("flip-up");
    else if (m.prevIdx < m.idx) m.row.classList?.add("flip-down");
    if (Math.abs(m.deltaY) >= 2 && m.row.style) {
      m.row.style.transition = "none";
      m.row.style.transform = `translateY(${m.deltaY}px)`;
      animated.push(m.row);
    }
  }

  // Passagem 3: 1 único reflow forçado na tabela inteira e 1 único rAF
  if (animated.length) {
    void tbody.offsetWidth;
    raf(() => {
      for (const row of animated) {
        row.style.transition = "transform 420ms cubic-bezier(0.22, 1, 0.36, 1)";
        row.style.transform = "";
      }
    });
  }

  const changedRows = moves.filter((m) => m.prevIdx !== m.idx).map((m) => m.row);
  if (changedRows.length) {
    setTimeout(() => {
      for (const row of changedRows) {
        row.classList?.remove("flip-up", "flip-down");
        if (row.style) row.style.transition = "";
      }
    }, 900);
  }
}
