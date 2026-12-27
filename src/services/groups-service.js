import { getCloudContext } from "./cloud-sync.js";
import { DEFAULT_SCORING } from "../domain/utils.js";

const GROUPS_COLLECTION = "groups";
const GROUP_CACHE_TTL_MS = 30_000;
const groupCache = new Map();

export function invalidateGroupCache(groupId) {
  if (!groupId) { groupCache.clear(); return; }
  for (const key of groupCache.keys()) {
    if (key.startsWith(`${groupId}:`)) groupCache.delete(key);
  }
}

export function normalizeInviteCode(raw) {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 16);
}

export function generateInviteCode(name = "BARFC") {
  const prefix = normalizeInviteCode(name).slice(0, 5) || "BARFC";
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let suffix = "";
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    const bytes = new Uint8Array(4);
    globalThis.crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length; i++) suffix += alphabet[bytes[i] % alphabet.length];
  } else {
    suffix = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4).padEnd(4, "7");
  }
  return normalizeInviteCode(`${prefix}${suffix}`).slice(0, 12);
}

export function isValidInviteCode(code) {
  return /^[A-Z0-9]{4,16}$/.test(String(code || ""));
}

export async function createGroup({
  name,
  inviteCode,
  visibility = "invite",
  competitionIds = ["brasileirao-serie-a-2027"],
  scoringRules = DEFAULT_SCORING,
  hideOpenPicks = false,
} = {}) {
  const ctx = await getCloudContext();
  if (!ctx?.auth?.currentUser) throw new Error("Faça login com Google para criar um grupo.");

  const user = ctx.auth.currentUser;
  const cleanName = String(name || "").trim().slice(0, 48);
  if (cleanName.length < 2) throw new Error("Informe um nome com pelo menos 2 caracteres.");

  const code = normalizeInviteCode(inviteCode) || generateInviteCode(cleanName);
  if (!isValidInviteCode(code)) throw new Error("Código de convite deve ter entre 4 e 16 letras/números.");

  const { collection, doc, writeBatch } = ctx.fsMod;
  const groupId = code.toLowerCase();
  const groupRef = doc(collection(ctx.db, GROUPS_COLLECTION), groupId);
  const memberRef = doc(ctx.db, GROUPS_COLLECTION, groupId, "members", user.uid);
  const now = new Date().toISOString();

  const groupData = {
    name: cleanName,
    inviteCode: code,
    visibility: visibility === "public" ? "public" : "invite",
    ownerId: user.uid,
    adminIds: [user.uid],
    competitionIds: Array.isArray(competitionIds) && competitionIds.length ? competitionIds.slice(0, 20) : ["brasileirao-serie-a-2027"],
    scoringRules: {
      cravada: Number(scoringRules?.cravada ?? DEFAULT_SCORING.cravada),
      vencedor: Number(scoringRules?.vencedor ?? DEFAULT_SCORING.vencedor),
      isolada: Number(scoringRules?.isolada ?? DEFAULT_SCORING.isolada),
    },
    hideOpenPicks: Boolean(hideOpenPicks),
    createdAt: now,
  };

  const batch = writeBatch(ctx.db);
  batch.set(groupRef, groupData);
  batch.set(memberRef, {
    displayName: String(user.displayName || "Admin").trim().slice(0, 48),
    photoURL: String(user.photoURL || ""),
    role: "owner",
    joinedAt: now,
  });
  await batch.commit();

  return { id: groupId, ...groupData };
}

export async function findGroupByCode(rawCode) {
  const ctx = await getCloudContext();
  if (!ctx) throw new Error("Nuvem indisponível neste ambiente.");
  const code = normalizeInviteCode(rawCode);
  if (!isValidInviteCode(code)) return null;

  const { collection, query, where, getDocs, doc, getDoc } = ctx.fsMod;
  // Tenta lookup direto pelo ID padronizado (1 leitura) antes de rodar query por inviteCode.
  const directSnap = await getDoc(doc(ctx.db, GROUPS_COLLECTION, code.toLowerCase()));
  if (directSnap.exists()) return { id: directSnap.id, ...directSnap.data() };

  // Query secundária restrita a grupos públicos (evita enumeração / permission-denied em grupos por convite).
  const q = query(
    collection(ctx.db, GROUPS_COLLECTION),
    where("inviteCode", "==", code),
    where("visibility", "==", "public")
  );
  const snap = await getDocs(q);
  if (snap.empty) return null;
  const first = snap.docs[0];
  return { id: first.id, ...first.data() };
}

export async function joinGroup(groupId, displayNameOverride = "") {
  const ctx = await getCloudContext();
  if (!ctx?.auth?.currentUser) throw new Error("Faça login com Google para entrar no grupo.");

  const user = ctx.auth.currentUser;
  const { doc, getDoc, setDoc } = ctx.fsMod;
  const memberRef = doc(ctx.db, GROUPS_COLLECTION, groupId, "members", user.uid);
  const existing = await getDoc(memberRef);
  if (existing.exists()) return { id: user.uid, ...existing.data(), alreadyMember: true };

  const memberData = {
    displayName: String(displayNameOverride || user.displayName || "Participante").trim().slice(0, 48),
    photoURL: String(user.photoURL || ""),
    role: "member",
    joinedAt: new Date().toISOString(),
  };
  await setDoc(memberRef, memberData);
  invalidateGroupCache(groupId);
  return { id: user.uid, ...memberData, alreadyMember: false };
}

export function mergePreservingLockedPicks(nextPicksByComp = {}, existingPicksByComp = {}, competitionId = "", lockedMatchIds = new Set()) {
  if (!lockedMatchIds || !lockedMatchIds.size || !competitionId) return nextPicksByComp;
  const merged = { ...nextPicksByComp };
  const nextComp = { ...(nextPicksByComp?.[competitionId] || {}) };
  const prevComp = existingPicksByComp?.[competitionId] || {};
  for (const mid of lockedMatchIds) {
    if (Object.prototype.hasOwnProperty.call(prevComp, mid)) {
      nextComp[mid] = prevComp[mid];
    } else {
      delete nextComp[mid];
    }
  }
  merged[competitionId] = nextComp;
  return merged;
}

export async function saveMemberPrediction(groupId, picksByCompetition = {}, displayNameOverride = "", { competitionId = "", lockedMatchIds = null } = {}) {
  const ctx = await getCloudContext();
  if (!ctx?.auth?.currentUser) throw new Error("Faça login com Google para salvar seus palpites no grupo.");

  const user = ctx.auth.currentUser;
  const { doc, getDoc, setDoc } = ctx.fsMod;
  const predRef = doc(ctx.db, GROUPS_COLLECTION, groupId, "predictions", user.uid);
  let safePicks = picksByCompetition;
  if (lockedMatchIds?.size && competitionId) {
    const existing = await getDoc(predRef);
    const prevPicks = existing.exists() ? (existing.data()?.picksByCompetition || {}) : {};
    safePicks = mergePreservingLockedPicks(picksByCompetition, prevPicks, competitionId, lockedMatchIds);
  }
  const payload = {
    picksByCompetition: safePicks,
    displayName: String(displayNameOverride || user.displayName || "Participante").trim().slice(0, 48),
    updatedAt: new Date().toISOString(),
  };
  await setDoc(predRef, payload);
  invalidateGroupCache(groupId);
  return payload;
}

export async function updateOwnGroupDisplayName(groupId, newName) {
  const ctx = await getCloudContext();
  if (!ctx?.auth?.currentUser) throw new Error("Faça login com Google para editar seu nome no grupo.");
  const cleanName = String(newName || "").trim().slice(0, 48);
  if (cleanName.length < 1) throw new Error("Informe um nome válido.");

  const uid = ctx.auth.currentUser.uid;
  const { doc, getDoc, updateDoc } = ctx.fsMod;
  await updateDoc(doc(ctx.db, GROUPS_COLLECTION, groupId, "members", uid), { displayName: cleanName });
  const predRef = doc(ctx.db, GROUPS_COLLECTION, groupId, "predictions", uid);
  const predSnap = await getDoc(predRef);
  if (predSnap.exists()) {
    await updateDoc(predRef, {
      displayName: cleanName,
      updatedAt: new Date().toISOString(),
    });
  }
  invalidateGroupCache(groupId);
  return cleanName;
}

export async function fetchGroupMembers(groupId, { force = false } = {}) {
  const cacheKey = `${groupId}:members`;
  const hit = groupCache.get(cacheKey);
  if (!force && hit && Date.now() - hit.ts < GROUP_CACHE_TTL_MS) return hit.data;

  const ctx = await getCloudContext();
  if (!ctx) return [];
  const { collection, getDocs } = ctx.fsMod;
  const snap = await getDocs(collection(ctx.db, GROUPS_COLLECTION, groupId, "members"));
  const data = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  groupCache.set(cacheKey, { ts: Date.now(), data });
  return data;
}

export async function fetchGroupPredictions(groupId, { onlySelf = false, force = false } = {}) {
  const cacheKey = `${groupId}:preds:${onlySelf ? "self" : "all"}`;
  const hit = groupCache.get(cacheKey);
  if (!force && hit && Date.now() - hit.ts < GROUP_CACHE_TTL_MS) return hit.data;

  const ctx = await getCloudContext();
  if (!ctx) return [];
  const { collection, doc, getDoc, getDocs } = ctx.fsMod;
  if (onlySelf) {
    if (!ctx.auth?.currentUser) return [];
    const snap = await getDoc(doc(ctx.db, GROUPS_COLLECTION, groupId, "predictions", ctx.auth.currentUser.uid));
    const data = snap.exists() ? [{ id: snap.id, ...snap.data() }] : [];
    groupCache.set(cacheKey, { ts: Date.now(), data });
    return data;
  }
  const snap = await getDocs(collection(ctx.db, GROUPS_COLLECTION, groupId, "predictions"));
  const data = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  groupCache.set(cacheKey, { ts: Date.now(), data });
  return data;
}

export async function fetchGroupLeaderboardSnapshot(groupId) {
  const ctx = await getCloudContext();
  if (!ctx) return null;
  const { doc, getDoc } = ctx.fsMod;
  const snap = await getDoc(doc(ctx.db, GROUPS_COLLECTION, groupId, "snapshots", "leaderboard"));
  return snap.exists() ? snap.data() : null;
}

export async function publishGroupLeaderboardSnapshot(groupId, rows = []) {
  const ctx = await getCloudContext();
  if (!ctx?.auth?.currentUser) throw new Error("Apenas admins autenticados podem publicar o ranking.");
  const { doc, setDoc } = ctx.fsMod;
  const payload = {
    rows: rows.slice(0, 100),
    updatedAt: new Date().toISOString(),
  };
  await setDoc(doc(ctx.db, GROUPS_COLLECTION, groupId, "snapshots", "leaderboard"), payload);
  return payload;
}
