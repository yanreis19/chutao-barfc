import { esc } from "../domain/utils.js";

const TEAM_LOGO_SIZES = { sm: 20, md: 28, lg: 34 };

export function renderTeamLogo(team, size = "md") {
  const px = typeof size === "number" ? Math.max(12, Math.round(size)) : (TEAM_LOGO_SIZES[size] || 28);
  const name = team?.name || team?.id || "Clube";
  const sigla = String(team?.id || "?").slice(0, 3).toUpperCase();
  const color = typeof team?.color === "string" && /^#[0-9a-fA-F]{6}$/.test(team.color) ? team.color : "#334155";
  const logo = team?.logo || "";
  const style = `width:${px}px;height:${px}px;--logo-bg:${color}`;
  const fallback = `<span class="team-logo-fallback" aria-hidden="true"${logo ? " hidden" : ""}>${esc(sigla)}</span>`;
  if (!logo) {
    return `<span class="team-logo" style="${style}" title="${esc(name)}">${fallback}</span>`;
  }
  return `<span class="team-logo" style="${style}"><img class="team-logo-img" src="${esc(logo)}" alt="Escudo do ${esc(name)}" width="${px}" height="${px}" loading="lazy" decoding="async">${fallback}</span>`;
}
