import { esc } from "../domain/utils.js";

function renderParticipantForm(form = []) {
  if (!form.length) return `<span class="delta same">—</span>`;
  return `<span class="form-list">${form.map((type) => {
    if (type === "cravada") return `<span class="form-dot form-cravada" title="Cravada">🎯</span>`;
    if (type === "vencedor") return `<span class="form-dot form-V" title="Vencedor/Empate">V</span>`;
    return `<span class="form-dot form-D" title="Isolada">×</span>`;
  }).join("")}</span>`;
}

function renderBadges(badges = []) {
  if (!badges.length) return "";
  return badges
    .map((b) => `<span class="user-badge badge-${esc(b.id)}" title="${esc(b.desc)}">${b.icon} ${esc(b.label)}</span>`)
    .join("");
}

export function renderRankingView({
  users,
  activeUser,
  rows,
  scope,
  activeRound,
  scoringRules,
  deltas = {},
  highlights = null,
  formAndBadges = {},
}) {
  const select = document.getElementById("user-select");
  select.innerHTML = users
    .map((u) => `<option value="${esc(u.id)}" ${u.id === activeUser.id ? "selected" : ""}>${esc(u.name)}</option>`)
    .join("");

  document.getElementById("btn-del-user").disabled = users.length <= 1;

  const activeStats = rows.find((r) => r.id === activeUser.id) || { pts: 0, cravadas: 0, vencedores: 0, isoladas: 0, totalPicks: 0, mediaPts: 0 };
  const activeBadges = formAndBadges[activeUser.id]?.badges || [];

  const rankFilters = document.getElementById("ranking-filters");
  if (rankFilters?.querySelectorAll) {
    rankFilters.querySelectorAll(".filter-pill").forEach((pill) => {
      pill.classList.toggle("active", pill.dataset.scope === scope);
      if (pill.dataset.scope === "round") pill.textContent = `${activeRound}ª Rodada`;
    });
  }

  document.getElementById("user-summary").innerHTML =
    `<span><strong>${esc(activeUser.name)}</strong>:</span>` +
    `<span><strong>${activeStats.pts}</strong> pts</span>` +
    `<span>🎯 ${activeStats.cravadas}</span>` +
    `<span>✅ ${activeStats.vencedores}</span>` +
    `<span>❌ ${activeStats.isoladas}</span>` +
    renderBadges(activeBadges);

  const hlEl = document.getElementById("ranking-highlights");
  if (hlEl) {
    const cards = [];
    if (highlights?.craque) {
      cards.push(`
        <div class="highlight-card craque">
          <span class="hl-icon">👑</span>
          <div>
            <div class="hl-label">Craque da ${highlights.round}ª Rodada</div>
            <div class="hl-value">${esc(highlights.craque.name)} <span>${highlights.craque.pts} pts</span></div>
          </div>
        </div>
      `);
    }
    if (highlights?.lanterna) {
      cards.push(`
        <div class="highlight-card lanterna">
          <span class="hl-icon">🏮</span>
          <div>
            <div class="hl-label">Lanterna da ${highlights.round}ª Rodada</div>
            <div class="hl-value">${esc(highlights.lanterna.name)} <span>${highlights.lanterna.pts} pts</span></div>
          </div>
        </div>
      `);
    }
    if (highlights?.reiCravada) {
      cards.push(`
        <div class="highlight-card sniper">
          <span class="hl-icon">🎯</span>
          <div>
            <div class="hl-label">Rei da Cravada</div>
            <div class="hl-value">${esc(highlights.reiCravada.name)} <span>${highlights.reiCravada.cravadas} cravada(s)</span></div>
          </div>
        </div>
      `);
    }
    hlEl.innerHTML = cards.join("");
    hlEl.hidden = cards.length === 0;
  }

  const sc = scoringRules || { cravada: 3, vencedor: 1, isolada: 0 };
  const head = document.getElementById("ranking-head");
  if (head) {
    head.innerHTML = `
      <tr>
        <th scope="col">#</th>
        <th scope="col" title="Variação desde a última rodada encerrada">Δ</th>
        <th scope="col" class="left">Participante</th>
        <th scope="col">Pts</th>
        <th scope="col">🎯 Cravadas (${sc.cravada})</th>
        <th scope="col">✅ Vencedores (${sc.vencedor})</th>
        <th scope="col">❌ Isoladas (${sc.isolada})</th>
        <th scope="col">Média</th>
        <th scope="col" title="Últimos 5 palpites avaliados">Ú5</th>
        <th scope="col">Palpites</th>
      </tr>
    `;
  }

  document.getElementById("ranking-body").innerHTML = rows.map((r, i) => {
    const medal = i === 0 && r.pts > 0 ? "🥇" : i === 1 && r.pts > 0 ? "🥈" : i === 2 && r.pts > 0 ? "🥉" : `${i + 1}`;
    const d = scope === "all" ? (deltas[r.id] || 0) : 0;
    const deltaHtml = d > 0
      ? `<td class="delta up">▲${d}</td>`
      : d < 0
      ? `<td class="delta down">▼${Math.abs(d)}</td>`
      : `<td class="delta same">—</td>`;
    const meta = formAndBadges[r.id] || { form: [], badges: [] };

    return `
      <tr class="clickable ${r.id === activeUser.id ? "active-user" : ""}" data-user-id="${esc(r.id)}">
        <td class="pos-cell">${medal}</td>
        ${deltaHtml}
        <td class="left team-name">
          ${esc(r.name)}
          ${r.id === activeUser.id ? `<span class="badge badge-c">ativo</span>` : ""}
          <span class="badge-row">${renderBadges(meta.badges)}</span>
        </td>
        <td class="pts">${r.pts}</td>
        <td>${r.cravadas}</td>
        <td>${r.vencedores}</td>
        <td>${r.isoladas}</td>
        <td>${Number(r.mediaPts ?? 0).toFixed(2)}</td>
        <td>${renderParticipantForm(meta.form)}</td>
        <td>${r.totalPicks}/${r.totalMatches}</td>
      </tr>
    `;
  }).join("");
}
