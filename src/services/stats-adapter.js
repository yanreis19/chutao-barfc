import { getCloudContext } from "./cloud-sync.js";

export const STATS_COLLECTION = "public_data";
export const STATS_DOC_ID = "brasileirao_stats";
export const DEFAULT_STATS_COMP_ID = "brasileirao-serie-a-2027";
const STATS_CACHE_TTL_MS = 60_000;
const STATS_STORAGE_KEY = "barfc_stats_cache_v1";

const statsCacheByComp = new Map();

function sanitizeDocSlug(compId) {
  return String(compId || DEFAULT_STATS_COMP_ID)
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "") || "brasileirao";
}

export function resolveStatsTarget(compOrMeta = null) {
  const compId = typeof compOrMeta === "string"
    ? compOrMeta
    : (compOrMeta?.id || compOrMeta?.competitionId || DEFAULT_STATS_COMP_ID);
  const isDefault = compId === DEFAULT_STATS_COMP_ID;
  const rawDoc = compOrMeta?.firestoreStatsDoc || (isDefault ? `${STATS_COLLECTION}/${STATS_DOC_ID}` : `${STATS_COLLECTION}/${sanitizeDocSlug(compId)}_stats`);
  const parts = String(rawDoc).split("/").filter(Boolean);
  const collection = parts.length >= 2 ? parts[0] : STATS_COLLECTION;
  const docId = parts.length >= 2 ? parts.slice(1).join("/") : (parts[0] || STATS_DOC_ID);
  const statsFile = String(compOrMeta?.statsFile || (isDefault ? "data/stats.json" : `data/stats/${compId}.json`)).replace(/^\.\//, "");
  const storageKey = isDefault ? STATS_STORAGE_KEY : `${STATS_STORAGE_KEY}:${compId}`;
  return {
    compId,
    collection,
    docId,
    docPath: `${collection}/${docId}`,
    statsFile,
    storageKey,
  };
}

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

export function getStatsBadgeMeta({
  source = "simulation-fallback",
  updatedAt = null,
  loading = false,
  docPath = `${STATS_COLLECTION}/${STATS_DOC_ID}`,
  statsFile = "data/stats.json",
} = {}) {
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
        ? `Conectado ao snapshot em nuvem (${docPath}) • Atualizado em ${formatted}`
        : `Conectado ao snapshot em nuvem (${docPath})`,
    };
  }
  if (source === "local-json") {
    return {
      cls: "local-json",
      label: "Dados: Backup Local (JSON)",
      detail: formatted ? `Atualizado em ${formatted}` : "",
      title: formatted
        ? `Sem conexão com o Firestore — usando backup local (${statsFile}) • ${formatted}`
        : `Sem conexão com o Firestore — usando backup local (${statsFile})`,
    };
  }
  return {
    cls: "simulation-fallback",
    label: "Dados: Fallback (Simulador)",
    detail: "",
    title: "Nenhuma fonte externa respondeu — usando valores derivados de simulation.js",
  };
}

function persistStatsLocal(storageKey, result) {
  try {
    globalThis.localStorage?.setItem(storageKey, JSON.stringify(result));
  } catch {
    // Ignora quota/modo privado
  }
}

function readStatsLocal(storageKey) {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey);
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

export function clearStatsCache(compId = null) {
  if (compId) statsCacheByComp.delete(compId);
  else statsCacheByComp.clear();
}

export async function loadStats({ force = false, competition = null, competitionId = null, statsFile = null, firestoreStatsDoc = null } = {}) {
  const meta = {
    ...(competition && typeof competition === "object" ? competition : {}),
    ...(competitionId ? { id: competitionId } : {}),
    ...(statsFile ? { statsFile } : {}),
    ...(firestoreStatsDoc ? { firestoreStatsDoc } : {}),
  };
  const target = resolveStatsTarget(Object.keys(meta).length ? meta : DEFAULT_STATS_COMP_ID);
  const cached = statsCacheByComp.get(target.compId);
  if (!force && cached && Date.now() - cached.ts < STATS_CACHE_TTL_MS) {
    return cached.result;
  }

  // 1) Snapshot único em nuvem (Firestore: 1 leitura, com timeout de 6s)
  try {
    const ctx = await withTimeout(getCloudContext(), 6000);
    if (ctx?.db && ctx?.fsMod?.doc && ctx?.fsMod?.getDoc) {
      const snap = await withTimeout(
        ctx.fsMod.getDoc(ctx.fsMod.doc(ctx.db, target.collection, target.docId)),
        6000
      );
      if (snap.exists()) {
        const data = snap.data();
        if (isValidStatsPayload(data)) {
          const result = {
            stats: data,
            source: "firestore",
            updatedAt: data.updatedAt || null,
            compId: target.compId,
            docPath: target.docPath,
            statsFile: target.statsFile,
          };
          statsCacheByComp.set(target.compId, { result, ts: Date.now() });
          persistStatsLocal(target.storageKey, result);
          return result;
        }
      }
    }
  } catch {
    // Segue para backup local sem interromper a live
  }

  // 2) Backup local da competição (timeout de 5s)
  try {
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const res = await withTimeout(
      fetch(`./${target.statsFile}?t=${Date.now()}`, {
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
        const result = {
          stats: data,
          source: "local-json",
          updatedAt: data.updatedAt || null,
          compId: target.compId,
          docPath: target.docPath,
          statsFile: target.statsFile,
        };
        statsCacheByComp.set(target.compId, { result, ts: Date.now() });
        persistStatsLocal(target.storageKey, result);
        return result;
      }
    }
  } catch {
    // Segue para último snapshot salvo em localStorage ou fallback do simulador
  }

  // 2b) Último snapshot válido persistido no navegador (útil em F5 offline / file://)
  const stored = readStatsLocal(target.storageKey);
  if (stored) {
    const result = {
      ...stored,
      compId: target.compId,
      docPath: target.docPath,
      statsFile: target.statsFile,
    };
    statsCacheByComp.set(target.compId, { result, ts: Date.now() });
    return result;
  }

  // 3) Fallback derivado de simulation.js (não cacheia para tentar recuperar na próxima chamada)
  return {
    stats: null,
    source: "simulation-fallback",
    updatedAt: null,
    compId: target.compId,
    docPath: target.docPath,
    statsFile: target.statsFile,
  };
}
