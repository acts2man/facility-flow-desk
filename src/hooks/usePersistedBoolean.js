import { useCallback, useState } from "react";

/** A true/false setting remembered in this browser (localStorage). */
export function usePersistedBoolean(key, initial) {
  const [value, setValue] = useState(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw === "true") return true;
      if (raw === "false") return false;
    } catch { /* storage unavailable */ }
    return initial;
  });
  const set = useCallback((next) => {
    setValue((prev) => {
      const v = typeof next === "function" ? next(prev) : next;
      try { localStorage.setItem(key, String(v)); } catch { /* ignore */ }
      return v;
    });
  }, [key]);
  return [value, set];
}
