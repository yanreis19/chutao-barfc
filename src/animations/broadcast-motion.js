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

  nextRows.forEach((row, idx) => {
    const prev = prevState.get(row.dataset.teamId);
    if (!prev) return;
    const rect = row.getBoundingClientRect?.();
    const deltaY = prev.top - (rect?.top ?? 0);

    if (prev.idx > idx) row.classList?.add("flip-up");
    else if (prev.idx < idx) row.classList?.add("flip-down");

    if (Math.abs(deltaY) >= 2 && row.style) {
      row.style.transition = "none";
      row.style.transform = `translateY(${deltaY}px)`;
      // Força reflow para o navegador registrar a posição inicial antes do glide.
      void row.offsetWidth;
      raf(() => {
        row.style.transition = "transform 420ms cubic-bezier(0.22, 1, 0.36, 1)";
        row.style.transform = "";
      });
    }

    if (prev.idx !== idx) {
      setTimeout(() => {
        row.classList?.remove("flip-up", "flip-down");
        if (row.style) row.style.transition = "";
      }, 900);
    }
  });
}
