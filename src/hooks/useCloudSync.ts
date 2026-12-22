import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut as firebaseSignOut, type User } from 'firebase/auth';
import type { LearnerStore } from '../../shared/types';
import { api } from '../api';
import { auth, googleProvider } from '../firebase';
import {
  buildCloudBaselineFingerprints,
  buildStoreSyncFingerprints,
  diffStoreFingerprints,
  mergeCloudAndLocalStore,
  type StoreSyncFingerprints,
} from '../services/cloudSyncHelpers';
import {
  pullCloudSnapshot,
  pushStoreToCloud,
  syncStoreDiffToCloud,
} from '../services/firestoreSync';

export interface CloudSyncController {
  authReady: boolean;
  user: User | null;
  busy: 'auth' | 'push' | 'pull' | 'auto' | null;
  lastSyncedAt: string | null;
  message: { kind: 'ok' | 'error'; text: string } | null;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  syncNow: () => Promise<boolean>;
  restoreNow: () => Promise<boolean>;
  retrySync: () => Promise<boolean>;
  dismissMessage: () => void;
}

function formatCloudError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  let text = raw;
  try {
    const parsed = JSON.parse(raw) as { error?: string };
    if (parsed && typeof parsed.error === 'string') {
      text = parsed.error;
    }
  } catch {
    // plain error message
  }
  const lower = text.toLowerCase();
  if (lower.includes('popup-closed-by-user')) return 'Sign-in window was closed before completing.';
  if (lower.includes('popup-blocked')) return 'Sign-in popup was blocked by your browser.';
  if (lower.includes('quota') || lower.includes('resource-exhausted')) {
    return 'Cloud storage quota exceeded. Please try again later.';
  }
  if (lower.includes('permission-denied') || lower.includes('insufficient permissions')) {
    return 'Access denied. Make sure you are signed in with a verified Google account.';
  }
  if (
    lower.includes('client is offline') ||
    lower.includes('could not reach cloud firestore') ||
    lower.includes('unavailable')
  ) {
    return 'Could not reach cloud storage right now. Your local changes are safe — check your connection and try again.';
  }
  return text || 'Cloud sync operation failed.';
}

const AUTO_SYNC_DEBOUNCE_MS = 200;
const AUTO_SYNC_MAX_WAIT_MS = 1000;
const PUSH_RETRY_DELAY_MS = 4000;
const PUSH_MAX_AUTO_RETRIES = 2;
const PULL_RETRY_DELAY_MS = 4000;
const PULL_MAX_AUTO_RETRIES = 2;
const PULL_FOCUS_RETRY_COOLDOWN_MS = 10_000;

export function useCloudSync({
  store,
  setStore,
  isStreaming,
}: {
  store: LearnerStore | null;
  setStore: React.Dispatch<React.SetStateAction<LearnerStore | null>>;
  isStreaming: boolean;
}): CloudSyncController {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [busy, setBusy] = useState<'auth' | 'push' | 'pull' | 'auto' | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [pullRetryTick, setPullRetryTick] = useState(0);

  const storeRef = useRef<LearnerStore | null>(store);
  storeRef.current = store;
  const userRef = useRef<User | null>(user);
  userRef.current = user;
  const isStreamingRef = useRef(isStreaming);
  isStreamingRef.current = isStreaming;

  const hydratedForUidRef = useRef<string | null>(null);
  const pullingForUidRef = useRef<string | null>(null);
  const pullRetryCountRef = useRef(0);
  const lastPullAttemptAtRef = useRef(0);
  const pullRetryTimerRef = useRef<number | null>(null);
  const lastSyncedFpRef = useRef<StoreSyncFingerprints | null>(null);
  const syncTimerRef = useRef<number | null>(null);
  const pushRetryTimerRef = useRef<number | null>(null);
  const pushRetryCountRef = useRef(0);
  const syncDirtySinceRef = useRef<number | null>(null);
  const inFlightSyncRef = useRef(false);
  const pendingResyncRef = useRef(false);

  const clearSyncTimer = useCallback(() => {
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    syncDirtySinceRef.current = null;
  }, []);

  const clearPushRetryTimer = useCallback(() => {
    if (pushRetryTimerRef.current !== null) {
      window.clearTimeout(pushRetryTimerRef.current);
      pushRetryTimerRef.current = null;
    }
  }, []);

  const clearPullRetryTimer = useCallback(() => {
    if (pullRetryTimerRef.current !== null) {
      window.clearTimeout(pullRetryTimerRef.current);
      pullRetryTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        clearSyncTimer();
        clearPushRetryTimer();
        clearPullRetryTimer();
        hydratedForUidRef.current = null;
        pullingForUidRef.current = null;
        pullRetryCountRef.current = 0;
        pushRetryCountRef.current = 0;
        lastPullAttemptAtRef.current = 0;
        lastSyncedFpRef.current = null;
        setLastSyncedAt(null);
      }
    });
    return () => {
      unsubscribe();
      clearSyncTimer();
      clearPushRetryTimer();
      clearPullRetryTimer();
    };
  }, [clearSyncTimer, clearPushRetryTimer, clearPullRetryTimer]);

  const runIncrementalPush = useCallback(async () => {
    const currentUser = userRef.current;
    const currentStore = storeRef.current;
    if (!currentUser || !currentUser.emailVerified || !currentStore) return;
    if (hydratedForUidRef.current !== currentUser.uid) return;
    if (isStreamingRef.current) return;

    if (inFlightSyncRef.current) {
      pendingResyncRef.current = true;
      return;
    }

    const nextFp = buildStoreSyncFingerprints(currentStore);
    const prevFp = lastSyncedFpRef.current;
    if (!prevFp) {
      lastSyncedFpRef.current = nextFp;
      return;
    }

    const diff = diffStoreFingerprints(prevFp, nextFp);
    if (!diff.hasAnyChange) return;

    clearPushRetryTimer();
    inFlightSyncRef.current = true;
    setBusy((prev) => prev ?? 'auto');
    try {
      await syncStoreDiffToCloud(currentUser, currentStore, diff);
      lastSyncedFpRef.current = nextFp;
      pushRetryCountRef.current = 0;
      const nowIso = new Date().toISOString();
      setLastSyncedAt(nowIso);
      setMessage((prev) => (prev?.kind === 'error' ? null : prev));
    } catch (err: unknown) {
      setMessage({ kind: 'error', text: formatCloudError(err) });
      if (pushRetryCountRef.current < PUSH_MAX_AUTO_RETRIES) {
        pushRetryCountRef.current += 1;
        clearPushRetryTimer();
        pushRetryTimerRef.current = window.setTimeout(() => {
          pushRetryTimerRef.current = null;
          void runIncrementalPush();
        }, PUSH_RETRY_DELAY_MS * pushRetryCountRef.current);
      }
    } finally {
      inFlightSyncRef.current = false;
      setBusy((prev) => (prev === 'auto' ? null : prev));
      if (pendingResyncRef.current) {
        pendingResyncRef.current = false;
        window.setTimeout(() => {
          void runIncrementalPush();
        }, 200);
      }
    }
  }, [clearPushRetryTimer]);

  const hasStore = store !== null;

  // Automatically restore & merge cloud data whenever the user is signed in and the workspace loads.
  useEffect(() => {
    if (!authReady || !user || !hasStore) return;
    if (!user.emailVerified) {
      setMessage({
        kind: 'error',
        text: 'Your Google email must be verified to use cloud sync.',
      });
      return;
    }
    if (hydratedForUidRef.current === user.uid || pullingForUidRef.current === user.uid) {
      return;
    }

    let cancelled = false;
    clearPullRetryTimer();
    pullingForUidRef.current = user.uid;
    lastPullAttemptAtRef.current = Date.now();
    setBusy('pull');

    (async () => {
      try {
        const localAtStart = storeRef.current;
        if (!localAtStart) return;
        const { cloudStore, snapshot } = await pullCloudSnapshot(user, localAtStart);
        if (cancelled) return;

        const latestLocal = storeRef.current ?? localAtStart;
        const { merged, didPullCloudData, needsInitialPush } = mergeCloudAndLocalStore(
          latestLocal,
          cloudStore,
          snapshot,
        );

        let effectiveStore = latestLocal;
        let baselineFp: StoreSyncFingerprints;
        if (didPullCloudData) {
          const imported = await api.importStore(merged);
          if (cancelled) return;
          effectiveStore = imported.store;
          setStore(imported.store);
          // Baseline reflects ONLY collections actually present in Firestore so missing
          // collections (e.g., local chat threads when Firestore has none yet) get uploaded.
          baselineFp = buildCloudBaselineFingerprints(cloudStore, snapshot);
        } else {
          baselineFp = buildStoreSyncFingerprints(effectiveStore);
        }

        lastSyncedFpRef.current = baselineFp;
        hydratedForUidRef.current = user.uid;
        pullRetryCountRef.current = 0;

        if (needsInitialPush) {
          if (!didPullCloudData) {
            const pushed = await pushStoreToCloud(user, effectiveStore);
            if (cancelled) return;
            lastSyncedFpRef.current = buildStoreSyncFingerprints(effectiveStore);
            setLastSyncedAt(new Date().toISOString());
            setMessage({
              kind: 'ok',
              text: `Backed up ${pushed.textbooks} notebooks, ${pushed.stateItems} state items, ${pushed.questions} questions, ${pushed.sessions} sessions, and ${pushed.threads} chats.`,
            });
          } else {
            const diff = diffStoreFingerprints(
              baselineFp,
              buildStoreSyncFingerprints(effectiveStore),
            );
            if (diff.hasAnyChange) {
              await syncStoreDiffToCloud(user, effectiveStore, diff);
              if (cancelled) return;
              lastSyncedFpRef.current = buildStoreSyncFingerprints(effectiveStore);
            }
            setLastSyncedAt(new Date().toISOString());
            setMessage((prev) => (prev?.kind === 'error' ? null : prev));
          }
        } else if (didPullCloudData) {
          lastSyncedFpRef.current = buildStoreSyncFingerprints(effectiveStore);
          setLastSyncedAt(new Date().toISOString());
          setMessage({
            kind: 'ok',
            text: `Synced ${effectiveStore.textbooks.length} notebooks, ${effectiveStore.state_items.length} state items, ${effectiveStore.questions.length} questions, ${effectiveStore.sessions.length} sessions, and ${effectiveStore.chat_threads.length} chats.`,
          });
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setMessage({ kind: 'error', text: formatCloudError(err) });
          if (pullRetryCountRef.current < PULL_MAX_AUTO_RETRIES) {
            pullRetryCountRef.current += 1;
            clearPullRetryTimer();
            pullRetryTimerRef.current = window.setTimeout(() => {
              pullRetryTimerRef.current = null;
              setPullRetryTick((t) => t + 1);
            }, PULL_RETRY_DELAY_MS * pullRetryCountRef.current);
          }
        }
      } finally {
        if (pullingForUidRef.current === user.uid) {
          pullingForUidRef.current = null;
        }
        if (!cancelled) {
          setBusy((prev) => (prev === 'pull' ? null : prev));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, user, hasStore, pullRetryTick, setStore, clearPullRetryTimer]);

  // Automatically retry initial cloud retrieve or pending incremental push on focus or reconnect.
  useEffect(() => {
    const maybeRetry = () => {
      const currentUser = userRef.current;
      if (!currentUser || !currentUser.emailVerified || !storeRef.current) return;
      if (hydratedForUidRef.current !== currentUser.uid) {
        if (pullingForUidRef.current === currentUser.uid) return;
        if (Date.now() - lastPullAttemptAtRef.current < PULL_FOCUS_RETRY_COOLDOWN_MS) return;
        setPullRetryTick((t) => t + 1);
        return;
      }
      pushRetryCountRef.current = 0;
      void runIncrementalPush();
    };
    window.addEventListener('online', maybeRetry);
    window.addEventListener('focus', maybeRetry);
    return () => {
      window.removeEventListener('online', maybeRetry);
      window.removeEventListener('focus', maybeRetry);
    };
  }, [runIncrementalPush]);

  // Debounced automatic incremental push whenever store changes after initial hydration.
  useEffect(() => {
    if (!authReady || !user || !user.emailVerified || !store) return;
    if (hydratedForUidRef.current !== user.uid) return;
    if (isStreaming) {
      clearSyncTimer();
      return;
    }

    const prevFp = lastSyncedFpRef.current;
    if (!prevFp) {
      lastSyncedFpRef.current = buildStoreSyncFingerprints(store);
      return;
    }

    const diff = diffStoreFingerprints(prevFp, buildStoreSyncFingerprints(store));
    if (!diff.hasAnyChange) {
      clearSyncTimer();
      return;
    }

    const now = Date.now();
    if (syncDirtySinceRef.current === null) {
      syncDirtySinceRef.current = now;
    }
    const elapsed = now - syncDirtySinceRef.current;
    const waitMs = Math.max(0, Math.min(AUTO_SYNC_DEBOUNCE_MS, AUTO_SYNC_MAX_WAIT_MS - elapsed));

    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
    }
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null;
      syncDirtySinceRef.current = null;
      void runIncrementalPush();
    }, waitMs);
  }, [authReady, user, store, isStreaming, clearSyncTimer, runIncrementalPush]);

  // Flush any pending unsaved changes immediately when the user leaves or hides the tab.
  useEffect(() => {
    const flushNow = () => {
      if (isStreamingRef.current) return;
      clearSyncTimer();
      void runIncrementalPush();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
      }
    };
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [clearSyncTimer, runIncrementalPush]);

  const signIn = useCallback(async () => {
    setBusy('auth');
    setMessage(null);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      if (cred.user && !cred.user.emailVerified) {
        setMessage({
          kind: 'error',
          text: 'Your Google email must be verified to use cloud sync.',
        });
      }
    } catch (err: unknown) {
      setMessage({ kind: 'error', text: formatCloudError(err) });
    } finally {
      setBusy(null);
    }
  }, []);

  const signOut = useCallback(async () => {
    clearSyncTimer();
    clearPullRetryTimer();
    setBusy('auth');
    setMessage(null);
    try {
      await firebaseSignOut(auth);
      hydratedForUidRef.current = null;
      pullingForUidRef.current = null;
      pullRetryCountRef.current = 0;
      lastPullAttemptAtRef.current = 0;
      lastSyncedFpRef.current = null;
      setLastSyncedAt(null);
    } catch (err: unknown) {
      setMessage({ kind: 'error', text: formatCloudError(err) });
    } finally {
      setBusy(null);
    }
  }, [clearSyncTimer, clearPullRetryTimer]);

  const syncNow = useCallback(async (): Promise<boolean> => {
    const currentUser = userRef.current;
    const currentStore = storeRef.current;
    if (!authReady || !currentUser || !currentStore) return false;
    clearSyncTimer();
    setBusy('push');
    setMessage(null);
    try {
      const result = await pushStoreToCloud(currentUser, currentStore);
      lastSyncedFpRef.current = buildStoreSyncFingerprints(currentStore);
      setLastSyncedAt(new Date().toISOString());
      setMessage({
        kind: 'ok',
        text: `Synced ${result.textbooks} notebooks, ${result.stateItems} state items, ${result.questions} questions, ${result.sessions} sessions, and ${result.threads} chats (${result.newMessages} new messages).`,
      });
      return true;
    } catch (err: unknown) {
      setMessage({ kind: 'error', text: formatCloudError(err) });
      return false;
    } finally {
      setBusy(null);
    }
  }, [authReady, clearSyncTimer]);

  const restoreNow = useCallback(async (): Promise<boolean> => {
    const currentUser = userRef.current;
    const currentStore = storeRef.current;
    if (!authReady || !currentUser || !currentStore) return false;
    clearSyncTimer();
    setBusy('pull');
    setMessage(null);
    try {
      const { cloudStore, snapshot } = await pullCloudSnapshot(currentUser, currentStore);
      if (!snapshot.hasAnyCloudData) {
        setMessage({ kind: 'ok', text: 'No cloud backup found for this account yet.' });
        return false;
      }
      const { merged } = mergeCloudAndLocalStore(currentStore, cloudStore, snapshot);
      const imported = await api.importStore(merged);
      setStore(imported.store);
      hydratedForUidRef.current = currentUser.uid;
      lastSyncedFpRef.current = buildCloudBaselineFingerprints(cloudStore, snapshot);
      setLastSyncedAt(new Date().toISOString());
      setMessage({
        kind: 'ok',
        text: `Restored ${imported.store.textbooks.length} notebooks, ${imported.store.state_items.length} state items, ${imported.store.questions.length} questions, ${imported.store.sessions.length} sessions, and ${imported.store.chat_threads.length} chats.`,
      });
      return true;
    } catch (err: unknown) {
      setMessage({ kind: 'error', text: formatCloudError(err) });
      return false;
    } finally {
      setBusy(null);
    }
  }, [authReady, clearSyncTimer, setStore]);

  const retrySync = useCallback(async (): Promise<boolean> => {
    const currentUser = userRef.current;
    if (!currentUser) return false;
    pullRetryCountRef.current = 0;
    if (hydratedForUidRef.current !== currentUser.uid) {
      setMessage(null);
      setPullRetryTick((t) => t + 1);
      return true;
    }
    return syncNow();
  }, [syncNow]);

  const dismissMessage = useCallback(() => {
    setMessage(null);
  }, []);

  return {
    authReady,
    user,
    busy,
    lastSyncedAt,
    message,
    signIn,
    signOut,
    syncNow,
    restoreNow,
    retrySync,
    dismissMessage,
  };
}
