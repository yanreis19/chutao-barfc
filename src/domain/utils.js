export const DEFAULT_SCORING = { cravada: 3, vencedor: 1, isolada: 0, bonusQualifier: 0 };

export function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function formatDatePt(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function getMatchRegularGoals(match) {
  if (!match) return { home: null, away: null };
  if (match.score?.regular) {
    return {
      home: match.score.regular.home ?? null,
      away: match.score.regular.away ?? null,
    };
  }
  return { home: match.homeGoals ?? null, away: match.awayGoals ?? null };
}

export function isDarkHexColor(hex) {
  if (typeof hex !== "string" || !/^#[0-9a-fA-F]{6}$/.test(hex)) return false;
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum < 0.16;
}

export function resolveBroadcastClubColor(hex, isDark = true, fallback = "#bbce00") {
  const safe = typeof hex === "string" && /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : fallback;
  return isDark && isDarkHexColor(safe) ? "#cbd5e1" : safe;
}
