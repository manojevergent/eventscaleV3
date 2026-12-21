"use client";

import { useSyncExternalStore } from "react";

const STORAGE_KEY = "es:selected-account";

export interface AccountOption {
  id: string;
  name: string;
  provider: string;
  status: string;
  demo: boolean;
}

interface Store {
  accountId: string | undefined;
  accounts: AccountOption[];
}

const state: Store = { accountId: undefined, accounts: [] };
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

export function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function getSnapshot(): Store {
  return state;
}

// Fetch accounts once; keep state synced across all mount points.
let started = false;
function ensureLoaded() {
  if (started) return;
  started = true;
  fetch("/api/providers")
    .then((r) => r.json())
    .then((json: { accounts?: Array<{ id?: string; name?: string; provider?: string; status?: string; config?: { demo?: boolean } }> }) => {
      const opts: AccountOption[] = (json.accounts || []).map((a) => ({
        id: a.id || "",
        name: a.name || "",
        provider: a.provider || "",
        status: a.status || "",
        demo: Boolean(a.config?.demo),
      }));
      state.accounts = opts;
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved && opts.some((o) => o.id === saved)) {
        state.accountId = saved;
      } else {
        const all = opts.filter((o) => o.provider === "aws" || o.provider === "gcp");
        state.accountId = all.length === 1 ? all[0].id : undefined;
      }
      emit();
    })
    .catch(() => {});
}

export function useSelectedAccount() {
  ensureLoaded();
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const setAccountId = (id: string) => {
    state.accountId = id;
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {}
    emit();
  };

  return { accountId: snap.accountId, setAccountId, accounts: snap.accounts };
}

export const PROVIDER_LABEL: Record<string, string> = {
  aws: "AWS",
  gcp: "GCP",
  azure: "Azure",
  newrelic: "New Relic",
};

export const PROVIDER_COLOR: Record<string, string> = {
  aws: "#f0a500",
  gcp: "#4285f4",
  azure: "#0078d4",
  newrelic: "#1c9f5a",
};
