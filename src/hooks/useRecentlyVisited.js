import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "sscrm.recentPages";
const MAX_ENTRIES = 5;

function loadRecent() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRecent(list) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* quota or disabled — ignore */
  }
}

/**
 * Tracks the user's recently visited CRM pages (per-browser via localStorage).
 *
 * Returns { recent, recordVisit, clear } where:
 *   - recent: array of { path, label, section, visitedAt } most recent first
 *   - recordVisit({ path, label, section }): prepend (deduped by path), cap at MAX_ENTRIES
 *
 * Synchronizes across components in the same tab via a "storage" event listener
 * plus a custom window event so the dropdown reflects new visits immediately.
 */
const UPDATE_EVENT = "sscrm:recentPagesUpdated";

export function useRecentlyVisited() {
  const [recent, setRecent] = useState(loadRecent);

  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === STORAGE_KEY) setRecent(loadRecent());
    };
    const onCustom = () => setRecent(loadRecent());
    window.addEventListener("storage", onStorage);
    window.addEventListener(UPDATE_EVENT, onCustom);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(UPDATE_EVENT, onCustom);
    };
  }, []);

  const recordVisit = useCallback((entry) => {
    if (!entry || !entry.path || !entry.label) return;
    const current = loadRecent();
    const filtered = current.filter((e) => e.path !== entry.path);
    const next = [
      { path: entry.path, label: entry.label, section: entry.section || null, visitedAt: Date.now() },
      ...filtered,
    ].slice(0, MAX_ENTRIES);
    saveRecent(next);
    setRecent(next);
    try {
      window.dispatchEvent(new CustomEvent(UPDATE_EVENT));
    } catch {
      /* noop */
    }
  }, []);

  const clear = useCallback(() => {
    saveRecent([]);
    setRecent([]);
    try {
      window.dispatchEvent(new CustomEvent(UPDATE_EVENT));
    } catch {
      /* noop */
    }
  }, []);

  return { recent, recordVisit, clear };
}
