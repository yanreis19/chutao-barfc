import { FIREBASE_CONFIG, CLOUD_COLLECTION, CLOUD_DOC_ID } from "./firebase-config.js";

const FIREBASE_SDK_VERSION = "11.0.2";
const FIREBASE_CDN = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;

let cloudCtx = null;
let initPromise = null;
let publishTimer = null;

export function isCloudConfigured(cfg = FIREBASE_CONFIG) {
  return Boolean(cfg?.apiKey && cfg?.projectId && cfg?.appId);
}

function canLoadRemoteSdk() {
  if (typeof location === "undefined") return false;
  return location.protocol === "https:" || location.protocol === "http:";
}

async function ensureCloudCtx() {
  if (cloudCtx) return cloudCtx;
  if (!isCloudConfigured() || !canLoadRemoteSdk()) return null;
  if (!initPromise) {
    initPromise = (async () => {
      try {
        const [appMod, authMod, fsMod] = await Promise.all([
          import(`${FIREBASE_CDN}/firebase-app.js`),
          import(`${FIREBASE_CDN}/firebase-auth.js`),
          import(`${FIREBASE_CDN}/firebase-firestore.js`),
        ]);
        const app = appMod.getApps().length
          ? appMod.getApp()
          : appMod.initializeApp(FIREBASE_CONFIG);
        const auth = authMod.getAuth(app);
        const db = fsMod.getFirestore(app);
        const docRef = fsMod.doc(db, CLOUD_COLLECTION, CLOUD_DOC_ID);
        cloudCtx = { auth, db, docRef, authMod, fsMod };
        return cloudCtx;
      } catch {
        // Fallback silencioso para modo local/offline
        return null;
      }
    })();
  }
  return initPromise;
}

export async function getCloudContext() {
  return ensureCloudCtx();
}

export async function initCloudSync({ onAuthChange, onRemoteDoc, onStatusChange } = {}) {
  if (!isCloudConfigured() || !canLoadRemoteSdk()) {
    onStatusChange?.("local");
    return { active: false };
  }
  onStatusChange?.("connecting");
  const ctx = await ensureCloudCtx();
  if (!ctx) {
    onStatusChange?.("local");
    return { active: false };
  }

  const unsubAuth = ctx.authMod.onAuthStateChanged(ctx.auth, (user) => {
    onAuthChange?.(user ? {
      uid: user.uid,
      displayName: user.displayName || "Produção",
    } : null);
  });

  const unsubDoc = ctx.fsMod.onSnapshot(
    ctx.docRef,
    (snap) => {
      onStatusChange?.("live");
      if (snap.exists()) onRemoteDoc?.(snap.data());
    },
    () => {
      onStatusChange?.("offline");
    }
  );

  return {
    active: true,
    unsubscribe: () => {
      unsubAuth?.();
      unsubDoc?.();
    },
  };
}

export async function signInProducer({ rememberMe = false } = {}) {
  const ctx = await ensureCloudCtx();
  if (!ctx) throw new Error("Nuvem indisponível neste ambiente.");
  const persistence = rememberMe
    ? ctx.authMod.browserLocalPersistence
    : ctx.authMod.browserSessionPersistence;
  if (typeof ctx.authMod.setPersistence === "function" && persistence) {
    await ctx.authMod.setPersistence(ctx.auth, persistence);
  }
  const provider = new ctx.authMod.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const cred = await ctx.authMod.signInWithPopup(ctx.auth, provider);
  return cred.user;
}

export function cancelPendingPublish() {
  clearTimeout(publishTimer);
  publishTimer = null;
}

export async function signOutProducer() {
  cancelPendingPublish();
  const ctx = await ensureCloudCtx();
  if (!ctx) return;
  await ctx.authMod.signOut(ctx.auth);
}

export function publishCloudStore(payload, { debounceMs = 800, onSaved, onError } = {}) {
  clearTimeout(publishTimer);
  publishTimer = setTimeout(async () => {
    const ctx = await ensureCloudCtx();
    if (!ctx || !ctx.auth.currentUser) return;
    try {
      const cleanPayload = {
        version: 2,
        users: payload.users,
        activeUserId: String(payload.activeUserId || payload.users?.[0]?.id || "u1").slice(0, 64),
        activeCompetitionId: String(payload.activeCompetitionId || "brasileirao-serie-a-2027").slice(0, 80),
        activeRound: Math.max(1, Math.min(100, Math.floor(Number(payload.activeRound) || 1))),
        updatedAt: new Date().toISOString(),
        updatedBy: String(ctx.auth.currentUser.displayName || "Produção").slice(0, 80),
      };
      await ctx.fsMod.setDoc(ctx.docRef, cleanPayload);
      onSaved?.(cleanPayload);
    } catch (err) {
      onError?.(err);
    }
  }, debounceMs);
}
