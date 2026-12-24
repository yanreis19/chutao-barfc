import { esc } from "../domain/utils.js";
import { normalizeInviteCode } from "../services/groups-service.js";

export function getInviteCodeFromSearch(search = "") {
  try {
    const params = new URLSearchParams(String(search || ""));
    const raw = params.get("grupo") || params.get("group") || "";
    const code = normalizeInviteCode(raw);
    return code.length >= 4 ? code : "";
  } catch {
    return "";
  }
}

export function buildGroupInviteUrl(baseUrl, code) {
  const cleanCode = normalizeInviteCode(code);
  const raw = String(baseUrl || "").split("#")[0];
  if (!raw) return `?grupo=${cleanCode}`;
  try {
    const u = new URL(raw);
    u.searchParams.set("grupo", cleanCode);
    return u.toString();
  } catch {
    const sep = raw.includes("?") ? "&" : "?";
    return `${raw.replace(/([?&])(grupo|group)=[^&]*&?/g, "$1").replace(/[?&]$/, "")}${sep}grupo=${cleanCode}`;
  }
}

export function renderGroupModalBody({
  user = null,
  activeGroup = null,
  recentGroups = [],
  pendingInviteGroup = null,
  pendingInviteCode = "",
  myGroupName = "",
  loading = false,
  error = "",
  statusMsg = "",
  cloudAvailable = true,
} = {}) {
  const authHtml = user
    ? `
      <div class="group-auth-bar">
        <span class="group-auth-info">👤 Conectado como <strong>${esc(user.displayName || "Participante")}</strong></span>
        <button type="button" class="btn btn-surface btn-icon" id="btn-group-signout">Sair</button>
      </div>
    `
    : `
      <div class="group-auth-bar">
        <div>
          <span class="group-auth-info">Entre com Google para criar, entrar em grupos e salvar seus palpites.</span>
          <label class="group-check" style="margin-top:6px;display:inline-flex;">
            <input type="checkbox" id="check-group-remember" />
            <span>Manter conectado neste dispositivo</span>
          </label>
        </div>
        <button type="button" class="btn btn-primary" id="btn-group-signin" ${cloudAvailable ? "" : "disabled"}>Entrar com Google</button>
      </div>
    `;

  const alertsHtml = `
    ${!cloudAvailable ? `<div class="group-alert warn">🟡 Nuvem indisponível neste modo (ex.: arquivo local <code>file://</code> ou sem conexão).</div>` : ""}
    ${loading ? `<div class="group-alert info">⏳ Carregando...</div>` : ""}
    ${error ? `<div class="group-alert warn">⚠️ ${esc(error)}</div>` : ""}
    ${statusMsg ? `<div class="group-alert ok">${esc(statusMsg)}</div>` : ""}
  `;

  const inviteHtml = pendingInviteGroup
    ? `
      <div class="group-invite-banner">
        <div>
          <div class="group-kicker">🎉 Bem-vindo ao convite!</div>
          <div class="group-card-title">${esc(pendingInviteGroup.name)} <span class="group-chip">${esc(pendingInviteGroup.inviteCode)}</span></div>
          <div class="group-card-meta">${pendingInviteGroup.hideOpenPicks ? "🔒 Palpites ocultos até o jogo" : "👁️ Palpites abertos"} • Escolha como quer aparecer no ranking:</div>
        </div>
        <div class="group-form-row">
          ${user ? `<input type="text" id="input-group-join-name" placeholder="Seu nome no ranking..." maxlength="48" value="${esc(user.displayName || "")}" autocomplete="off" />` : ""}
          <button type="button" class="btn btn-primary" id="btn-group-accept-invite" data-group-id="${esc(pendingInviteGroup.id)}" ${user ? "" : "disabled"}>
            ${user ? "Entrar no grupo" : "Faça login acima"}
          </button>
          <button type="button" class="btn btn-surface btn-icon" id="btn-group-dismiss-invite" aria-label="Dispensar convite">✕</button>
        </div>
      </div>
    `
    : pendingInviteCode && !loading
      ? `<div class="group-alert warn">Nenhum grupo encontrado para o código <strong>${esc(pendingInviteCode)}</strong>.</div>`
      : "";

  const activeHtml = user && activeGroup
    ? `
      <div class="group-card active">
        <div class="group-card-head">
          <div>
            <div class="group-kicker">Grupo ativo</div>
            <div class="group-card-title">${esc(activeGroup.name)} <span class="group-chip">${esc(activeGroup.inviteCode)}</span></div>
            <div class="group-card-meta">${activeGroup.visibility === "public" ? "🌐 Público" : "🔑 Por convite"} • ${activeGroup.hideOpenPicks ? "Palpites sigilosos" : "Palpites abertos"}</div>
          </div>
          <button type="button" class="btn btn-surface btn-icon" id="btn-group-deactivate" title="Alternar para o bolão principal sem apagar seus dados no grupo">⇄ Bolão principal</button>
        </div>
        <div class="group-actions">
          <button type="button" class="btn btn-primary" id="btn-group-save-picks" ${user ? "" : "disabled"}>💾 Salvar meus palpites no grupo</button>
          <button type="button" class="btn btn-surface" id="btn-group-copy-invite" data-code="${esc(activeGroup.inviteCode)}">🔗 Copiar convite</button>
        </div>
        <form class="group-form-row" id="form-group-rename-self">
          <input type="text" id="input-group-display-name" placeholder="Meu nome neste grupo" maxlength="48" value="${esc(myGroupName || user.displayName || "")}" required />
          <button type="submit" class="btn btn-surface btn-icon">✏️ Salvar nome</button>
        </form>
      </div>
    `
    : "";

  const joinHtml = `
    <div class="group-section">
      <h3>Entrar por código de convite</h3>
      <form class="group-form-row" id="form-group-join">
        <input type="text" id="input-group-code" placeholder="Ex.: RESENHA26" maxlength="16" value="${esc(pendingInviteCode)}" autocomplete="off" />
        <button type="submit" class="btn btn-surface" ${cloudAvailable ? "" : "disabled"}>Buscar / Entrar</button>
      </form>
    </div>
  `;

  const createHtml = `
    <div class="group-section">
      <h3>Criar novo grupo</h3>
      <form class="group-form-stack" id="form-group-create">
        <div class="group-form-row">
          <input type="text" id="input-group-name" placeholder="Nome do grupo (ex.: Galera do BAR)" maxlength="48" required ${user ? "" : "disabled"} />
          <input type="text" id="input-group-custom-code" placeholder="Código opcional" maxlength="16" autocomplete="off" ${user ? "" : "disabled"} />
        </div>
        <div class="group-form-opts">
          <label class="group-check">
            <select id="select-group-visibility" ${user ? "" : "disabled"}>
              <option value="invite">🔑 Por convite</option>
              <option value="public">🌐 Público</option>
            </select>
          </label>
          <label class="group-check">
            <input type="checkbox" id="check-group-hide-picks" ${user ? "" : "disabled"} />
            <span>Ocultar palpites abertos</span>
          </label>
          <button type="submit" class="btn btn-primary" ${user ? "" : "disabled"}>+ Criar grupo</button>
        </div>
      </form>
    </div>
  `;

  const listHtml = user && recentGroups.length
    ? `
      <div class="group-section">
        <h3>Meus grupos neste navegador</h3>
        <div class="group-list">
          ${recentGroups.map((g) => `
            <div class="group-list-item ${activeGroup?.id === g.id ? "is-active" : ""}">
              <div>
                <strong>${esc(g.name)}</strong>
                <span class="group-chip">${esc(g.inviteCode)}</span>
              </div>
              <div class="group-actions">
                <button type="button" class="btn btn-surface btn-icon" data-group-activate="${esc(g.id)}">${activeGroup?.id === g.id ? "Ativo" : "Usar"}</button>
                <button type="button" class="btn btn-surface btn-icon" data-group-remove="${esc(g.id)}" title="Remover da lista local">✕</button>
              </div>
            </div>
          `).join("")}
        </div>
      </div>
    `
    : "";

  return `${authHtml}${alertsHtml}${inviteHtml}${activeHtml}${joinHtml}${createHtml}${listHtml}`;
}
