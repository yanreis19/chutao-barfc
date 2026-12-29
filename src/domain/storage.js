export const STORAGE_KEY = "barfc_bolao_v2";
export const LEGACY_STORAGE_KEY = "barfc_bolao_v1";
export const DEFAULT_COMPETITION_ID = "brasileirao-serie-a-2027";

const SEASON_TO_COMP_ID = {
  "2026": "brasileirao-serie-a-2026",
  "2027": "brasileirao-serie-a-2027",
};

export function createDefaultStore(defaultCompetitionId = DEFAULT_COMPETITION_ID) {
  return {
    version: 2,
    activeUserId: "u1",
    activeCompetitionId: defaultCompetitionId,
    users: [{ id: "u1", name: "Participante 1", picksByCompetition: {} }],
  };
}

const MAX_DECOMPRESSED_BYTES = 256 * 1024;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const isSafeKey = (k) => typeof k === "string" && !UNSAFE_KEYS.has(k);

function mapLegacySeasonsToCompetitions(picksBySeason = {}) {
  const picksByCompetition = {};
  Object.entries(picksBySeason || {}).forEach(([season, picks]) => {
    if (!isSafeKey(season)) return;
    const compId = SEASON_TO_COMP_ID[season] || `brasileirao-serie-a-${season}`;
    if (!isSafeKey(compId)) return;
    picksByCompetition[compId] = { ...(picksByCompetition[compId] || {}), ...picks };
  });
  return picksByCompetition;
}

function sanitizePicksByCompetition(rawMap) {
  const out = {};
  if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) return out;
  Object.entries(rawMap).forEach(([compId, picks]) => {
    if (!isSafeKey(compId) || !picks || typeof picks !== "object" || Array.isArray(picks)) return;
    const cleanPicks = {};
    Object.entries(picks).forEach(([mid, pair]) => {
      if (!isSafeKey(mid) || !pair || typeof pair !== "object") return;
      cleanPicks[mid] = { home: String(pair.home ?? ""), away: String(pair.away ?? "") };
    });
    out[compId] = cleanPicks;
  });
  return out;
}

export function normalizeFullStore(parsed, defaultCompetitionId = DEFAULT_COMPETITION_ID) {
  if (!Array.isArray(parsed?.users) || !parsed.users.length) return null;
  const users = parsed.users.map((u, idx) => {
    const picksByCompetition = u.picksByCompetition && typeof u.picksByCompetition === "object"
      ? sanitizePicksByCompetition(u.picksByCompetition)
      : mapLegacySeasonsToCompetitions(u.picksBySeason);
    return {
      id: String(u.id || `imp_${idx}`),
      name: String(u.name || `Participante ${idx + 1}`).slice(0, 24),
      picksByCompetition,
    };
  });
  const activeOk = users.some((u) => u.id === parsed.activeUserId);
  return {
    version: 2,
    activeUserId: activeOk ? String(parsed.activeUserId) : users[0].id,
    activeCompetitionId: String(parsed.activeCompetitionId || defaultCompetitionId),
    users,
  };
}

export function loadStore(storage = globalThis.localStorage, defaultCompetitionId = DEFAULT_COMPETITION_ID) {
  try {
    if (!storage) return createDefaultStore(defaultCompetitionId);
    const rawV2 = storage.getItem(STORAGE_KEY);
    if (rawV2) {
      return normalizeFullStore(JSON.parse(rawV2), defaultCompetitionId) || createDefaultStore(defaultCompetitionId);
    }
    const rawV1 = storage.getItem(LEGACY_STORAGE_KEY);
    if (rawV1) {
      const migrated = normalizeFullStore(JSON.parse(rawV1), defaultCompetitionId);
      if (migrated) {
        storage.setItem(STORAGE_KEY, JSON.stringify(migrated));
        return migrated;
      }
    }
    return createDefaultStore(defaultCompetitionId);
  } catch {
    return createDefaultStore(defaultCompetitionId);
  }
}

export function saveStore(store, { silent = false, storage = globalThis.localStorage, onFeedback = null } = {}) {
  try {
    if (!storage) return false;
    const payload = JSON.stringify(store);
    storage.setItem(STORAGE_KEY, payload);
    const ok = storage.getItem(STORAGE_KEY) === payload;
    if (onFeedback && (!silent || !ok)) onFeedback(ok);
    return ok;
  } catch {
    if (onFeedback) onFeedback(false);
    return false;
  }
}

export function bytesToBase64Url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlToBytes(b64) {
  const norm = b64.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm + "=".repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function toBase64Url(str) {
  return bytesToBase64Url(new TextEncoder().encode(str));
}

export function fromBase64Url(b64) {
  return new TextDecoder().decode(base64UrlToBytes(b64));
}

export function serializeCompactStore(store) {
  const compactUsers = store.users.map((u) => {
    const comps = {};
    Object.entries(u.picksByCompetition || {}).forEach(([compId, picks]) => {
      const clean = {};
      Object.entries(picks || {}).forEach(([mid, p]) => {
        if (p && p.home !== "" && p.away !== "") clean[mid] = [p.home, p.away];
      });
      if (Object.keys(clean).length) comps[compId] = clean;
    });
    return { i: u.id, n: u.name, c: comps };
  });
  return JSON.stringify({ v: 2, a: store.activeUserId, k: store.activeCompetitionId || DEFAULT_COMPETITION_ID, u: compactUsers });
}

function parseCompactPicksMap(sourceMap = {}, mapKey = (k) => k) {
  const out = {};
  Object.entries(sourceMap).forEach(([rawKey, picks]) => {
    if (!isSafeKey(rawKey)) return;
    const compId = mapKey(rawKey);
    if (!isSafeKey(compId)) return;
    out[compId] = {};
    Object.entries(picks || {}).forEach(([mid, pair]) => {
      if (!isSafeKey(mid)) return;
      if (Array.isArray(pair) && pair.length === 2) {
        out[compId][mid] = { home: String(pair[0]), away: String(pair[1]) };
      }
    });
  });
  return out;
}

export function parseCompactStore(jsonText, defaultCompetitionId = DEFAULT_COMPETITION_ID) {
  const parsed = JSON.parse(jsonText);
  if (!Array.isArray(parsed?.u) || !parsed.u.length) return null;
  const users = parsed.u.map((u, idx) => {
    // Suporta formato v2 (u.c keyed por competitionId) e legado v1 (u.p keyed por season)
    const picksByCompetition = u.c
      ? parseCompactPicksMap(u.c)
      : parseCompactPicksMap(u.p, (season) => SEASON_TO_COMP_ID[season] || `brasileirao-serie-a-${season}`);
    return {
      id: String(u.i || `imp_${idx}`),
      name: String(u.n || `Participante ${idx + 1}`).slice(0, 24),
      picksByCompetition,
    };
  });
  const activeOk = users.some((u) => u.id === parsed.a);
  return {
    version: 2,
    activeUserId: activeOk ? String(parsed.a) : users[0].id,
    activeCompetitionId: String(parsed.k || defaultCompetitionId),
    users,
  };
}

export function encodeStoreToHash(store) {
  return `#bolao=${toBase64Url(serializeCompactStore(store))}`;
}

export function decodeStoreFromHash(hash) {
  if (!hash || !hash.includes("bolao=")) return null;
  const match = hash.match(/bolao=([A-Za-z0-9\-_]+)/);
  if (!match) return null;
  try {
    return parseCompactStore(fromBase64Url(match[1]));
  } catch {
    return null;
  }
}

export async function encodeStoreToHashAsync(store) {
  const json = serializeCompactStore(store);
  if (typeof CompressionStream === "function" && typeof Response === "function") {
    try {
      const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("deflate-raw"));
      const buf = await new Response(stream).arrayBuffer();
      return `#bolaoz=${bytesToBase64Url(new Uint8Array(buf))}`;
    } catch {
      // Fallback para formato sem compressão
    }
  }
  return `#bolao=${toBase64Url(json)}`;
}

export async function decodeStoreFromHashAsync(hash) {
  if (!hash) return null;
  if (hash.includes("bolaoz=") && typeof DecompressionStream === "function" && typeof Response === "function") {
    const match = hash.match(/bolaoz=([A-Za-z0-9\-_]+)/);
    if (match) {
      try {
        const bytes = base64UrlToBytes(match[1]);
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        const reader = stream.getReader();
        const chunks = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > MAX_DECOMPRESSED_BYTES) {
            await reader.cancel();
            return null;
          }
          chunks.push(value);
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        return parseCompactStore(new TextDecoder().decode(merged));
      } catch {
        return null;
      }
    }
  }
  return decodeStoreFromHash(hash);
}

export function isUntouchedDefaultStore(store) {
  if (store.users.length !== 1 || store.users[0].id !== "u1") return false;
  return Object.values(store.users[0].picksByCompetition || {}).every((p) => !Object.keys(p || {}).length);
}

export function clonePlain(val) {
  return typeof globalThis.structuredClone === "function"
    ? globalThis.structuredClone(val)
    : JSON.parse(JSON.stringify(val));
}

export function mergeStores(currentStore, importedStore) {
  if (!importedStore?.users?.length) return currentStore;
  if (isUntouchedDefaultStore(currentStore)) return importedStore;

  const mergedUsers = currentStore.users.map((u) => ({
    ...u,
    picksByCompetition: clonePlain(u.picksByCompetition || {}),
  }));
  let nextActiveId = currentStore.activeUserId;

  importedStore.users.forEach((imp) => {
    const target = mergedUsers.find(
      (u) => u.id === imp.id || u.name.toLowerCase() === imp.name.toLowerCase()
    );
    if (target) {
      Object.entries(imp.picksByCompetition || {}).forEach(([compId, picks]) => {
        if (!isSafeKey(compId) || !picks || typeof picks !== "object") return;
        const safePicks = sanitizePicksByCompetition({ [compId]: picks })[compId] || {};
        target.picksByCompetition[compId] = { ...(target.picksByCompetition[compId] || {}), ...safePicks };
      });
      if (imp.id === importedStore.activeUserId) nextActiveId = target.id;
    } else {
      mergedUsers.push(imp);
      if (imp.id === importedStore.activeUserId) nextActiveId = imp.id;
    }
  });

  return {
    version: 2,
    activeUserId: nextActiveId,
    activeCompetitionId: currentStore.activeCompetitionId || importedStore.activeCompetitionId || DEFAULT_COMPETITION_ID,
    users: mergedUsers,
  };
}
