import { getCloudContext } from "./cloud-sync.js";

export const STATS_COLLECTION = "public_data";
export const STATS_DOC_ID = "brasileirao_stats";

function isValidStatsPayload(data) {
  return Boolean(
    data &&
    typeof data === "object" &&
    data.clubs &&
    typeof data.clubs === "object" &&
    !Array.isArray(data.clubs) &&
    Object.keys(data.clubs).length > 0
  );
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function formatStatsUpdatedAt(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";
  const dayMonth = date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const time = date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return `${dayMonth} às ${time}`;
}

export function getStatsBadgeMeta({ source = "simulation-fallback", updatedAt = null, loading = false } = {}) {
  if (loading) {
    return {
      cls: "loading",
      label: "Atualizando...",
      detail: "",
      title: "Recarregando snapshot de estatísticas...",
    };
  }
  const formatted = formatStatsUpdatedAt(updatedAt);
  if (source === "firestore") {
    return {
      cls: "firestore",
      label: "Dados: Nuvem (Firestore)",
      detail: formatted ? `Atualizado em ${formatted}` : "",
      title: formatted
        ? `Conectado ao snapshot em nuvem (${STATS_COLLECTION}/${STATS_DOC_ID}) • Atualizado em ${formatted}`
        : `Conectado ao snapshot em nuvem (${STATS_COLLECTION}/${STATS_DOC_ID})`,
    };
  }
  if (source === "local-json") {
    return {
      cls: "local-json",
      label: "Dados: Backup Local (JSON)",
      detail: formatted ? `Atualizado em ${formatted}` : "",
      title: formatted
        ? `Sem conexão com o Firestore — usando backup local (data/stats.json) • ${formatted}`
        : "Sem conexão com o Firestore — usando backup local (data/stats.json)",
    };
  }
  return {
    cls: "simulation-fallback",
    label: "Dados: Fallback (Simulador)",
    detail: "",
    title: "Nenhuma fonte externa respondeu — usando valores derivados de simulation.js",
  };
}

const STATS_CACHE_TTL_MS = 60_000;
const STATS_STORAGE_KEY = "barfc_stats_cache_v1";
let statsCache = null;
let statsCacheTs = 0;

function persistStatsLocal(result) {
  try {
    globalThis.localStorage?.setItem(STATS_STORAGE_KEY, JSON.stringify(result));
  } catch {
    // Ignora quota/modo privado
  }
}

function readStatsLocal() {
  try {
    const raw = globalThis.localStorage?.getItem(STATS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && isValidStatsPayload(parsed.stats)) {
      return {
        stats: parsed.stats,
        source: parsed.source === "firestore" ? "local-json" : (parsed.source || "local-json"),
        updatedAt: parsed.updatedAt || parsed.stats.updatedAt || null,
      };
    }
  } catch {
    // Ignora cache corrompido
  }
  return null;
}

export async function loadStats({ force = false } = {}) {
  if (!force && statsCache && Date.now() - statsCacheTs < STATS_CACHE_TTL_MS) {
    return statsCache;
  }

  // 1) Snapshot único em nuvem (Firestore: 1 leitura, com timeout de 6s)
  try {
    const ctx = await withTimeout(getCloudContext(), 6000);
    if (ctx?.db && ctx?.fsMod?.doc && ctx?.fsMod?.getDoc) {
      const snap = await withTimeout(
        ctx.fsMod.getDoc(ctx.fsMod.doc(ctx.db, STATS_COLLECTION, STATS_DOC_ID)),
        6000
      );
      if (snap.exists()) {
        const data = snap.data();
        if (isValidStatsPayload(data)) {
          const result = { stats: data, source: "firestore", updatedAt: data.updatedAt || null };
          statsCache = result;
          statsCacheTs = Date.now();
          persistStatsLocal(result);
          return result;
        }
      }
    }
  } catch {
    // Segue para backup local sem interromper a live
  }

  // 2) Backup local em data/stats.json (timeout de 5s)
  try {
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const res = await withTimeout(
      fetch(`./data/stats.json?t=${Date.now()}`, {
        cache: "no-store",
        ...(ctrl ? { signal: ctrl.signal } : {}),
      }).finally(() => {}),
      5000
    ).catch((err) => {
      ctrl?.abort();
      throw err;
    });
    if (res?.ok) {
      const data = await res.json();
      if (isValidStatsPayload(data)) {
        const result = { stats: data, source: "local-json", updatedAt: data.updatedAt || null };
        statsCache = result;
        statsCacheTs = Date.now();
        persistStatsLocal(result);
        return result;
      }
    }
  } catch {
    // Segue para último snapshot salvo em localStorage ou fallback do simulador
  }

  // 2b) Último snapshot válido persistido no navegador (útil em F5 offline / file://)
  const stored = readStatsLocal();
  if (stored) {
    statsCache = stored;
    statsCacheTs = Date.now();
    return stored;
  }

  // 3) Fallback derivado de simulation.js (não cacheia para tentar recuperar na próxima chamada)
  return {
    stats: null,
    source: "simulation-fallback",
    updatedAt: null,
  };
}
