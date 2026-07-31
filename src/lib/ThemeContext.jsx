import React, { createContext, useContext, useCallback, useEffect, useRef, useState } from 'react';
import { base44 } from '@/api/base44Client';
import { useAuth } from '@/lib/AuthContext';

// ---------------------------------------------------------------------------
// Per-user light/dark theme.
//
// The choice is persisted on the signed-in human's `user_profile` row (the
// `theme` column, 'light' | 'dark') — NOT in localStorage/sessionStorage — so
// it follows the user across devices and browsers. It is read back on sign-in
// via base44.auth.me() (exposed as `actualUser.theme`) and written via
// base44.auth.updateMe({ theme }).
//
// Applying the theme = toggling the `.dark` class on <html>; every colour token
// in index.css resolves through hsl(var(--...)), so the whole app re-themes.
//
// Impersonation note: the toggle always reflects and writes the REAL human's
// preference (`actualUser`), never the impersonated identity — a UI preference
// belongs to the person at the keyboard.
// ---------------------------------------------------------------------------

const ThemeContext = createContext(null);

const THEMES = ['light', 'dark'];
const normalizeTheme = (t) => (t === 'dark' ? 'dark' : 'light');

// Toggle the `.dark` class the Tailwind `darkMode: ["class"]` config keys off.
function applyThemeClass(theme) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', theme === 'dark');
}

export function ThemeProvider({ children }) {
  const { actualUser } = useAuth();

  // null until the profile resolves, then 'light' | 'dark'. Kept in state so a
  // toggle repaints immediately (optimistic) without waiting on the DB write.
  const [theme, setThemeState] = useState(null);
  // The user id the current `theme` was seeded from. Re-seed only when the
  // signed-in human actually changes (sign-in / account switch) — never on a
  // background profile refetch, which would clobber an unsaved toggle.
  const seededForUserId = useRef(undefined);

  // Seed from the profile row on sign-in / account switch.
  useEffect(() => {
    const uid = actualUser?.id ?? null;
    if (uid === seededForUserId.current) return;
    seededForUserId.current = uid;
    setThemeState(uid ? normalizeTheme(actualUser?.theme) : null);
  }, [actualUser?.id, actualUser?.theme]);

  // Apply whenever the resolved theme changes; on unmount (sign-out) drop the
  // class so the pre-auth login screen never inherits a stale dark shell.
  useEffect(() => {
    if (theme === null) return;
    applyThemeClass(theme);
  }, [theme]);
  useEffect(() => () => applyThemeClass('light'), []);

  const setTheme = useCallback(async (next) => {
    const value = normalizeTheme(next);
    setThemeState(value); // optimistic — repaint now
    applyThemeClass(value);
    try {
      // Targets the authenticated user's own row server-side (auth.uid()), so
      // this always writes the real human's preference, even mid-impersonation.
      await base44.auth.updateMe({ theme: value });
    } catch (err) {
      // The theme still applies for the session; only the cross-device persist
      // failed. Surfaced to the console rather than a toast to avoid noise.
      console.error('[Theme] failed to persist theme to profile:', err);
    }
  }, []);

  const toggleTheme = useCallback(
    () => setTheme(theme === 'dark' ? 'light' : 'dark'),
    [theme, setTheme],
  );

  return (
    <ThemeContext.Provider
      value={{ theme: theme ?? 'light', isDark: theme === 'dark', setTheme, toggleTheme, THEMES }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within a ThemeProvider');
  return ctx;
}
