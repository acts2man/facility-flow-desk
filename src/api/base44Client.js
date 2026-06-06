import { createClient } from '@base44/sdk';
import { appParams } from '@/lib/app-params';
import { supabase } from '@/lib/supabaseClient';
import { makeSupabaseEntities } from '@/api/supabaseEntities';

const { appId, token, functionsVersion, appBaseUrl } = appParams;

// Off-platform safety: the real @base44/sdk client is now only used for
// `.integrations` (everything else is overridden below). A missing/blank
// VITE_BASE44_APP_ID must NOT throw at import time and white-screen the app, so
// we wrap creation and fall back to a stub. The stub's integration calls throw
// a clear error only when actually invoked — never at module load.
function makeBase44Stub() {
  const unavailable = () => {
    throw new Error('Base44 integrations not available off-platform');
  };
  return {
    integrations: {
      Core: {
        UploadFile: unavailable,
      },
    },
  };
}

let base44Client;
try {
  //Create a client with authentication required
  base44Client = createClient({
    appId,
    token,
    functionsVersion,
    serverUrl: '',
    requiresAuth: false,
    appBaseUrl
  });
} catch (err) {
  console.warn('[strangler] Base44 SDK client unavailable off-platform; integrations disabled until called.', err);
  base44Client = makeBase44Stub();
}

// ---------------------------------------------------------------------------
// Strangler-migration hybrid client.
//
// `.entities`     -> backed by Supabase (src/api/supabaseEntities.js).
// `.auth`         -> backed by Supabase Auth (object below).
// `.functions`    -> no-op shim (backend functions not yet ported to Supabase).
// `.integrations` -> still delegate to the real @base44/sdk client, unchanged.
//
// All importers keep `import { base44 } from '@/api/base44Client'` and the same
// call shapes; only the data/auth/function *backends* move off Base44. The
// Proxy intercepts the overridden top-level properties and forwards everything
// else (e.g. `.integrations`) to the genuine Base44 client via Reflect.get.
// ---------------------------------------------------------------------------
const supabaseEntities = makeSupabaseEntities(supabase);

// Derive a {first,last} name pair from Supabase user_metadata, falling back to
// the email local-part ("jane.doe@x.com" -> "Jane Doe").
function deriveName(user) {
  const meta = user?.user_metadata || {};
  let first = meta.first_name || meta.given_name || '';
  let last = meta.last_name || meta.family_name || '';

  if (!first && !last && meta.full_name) {
    const parts = String(meta.full_name).trim().split(/\s+/);
    first = parts[0] || '';
    last = parts.slice(1).join(' ') || '';
  }

  if (!first && !last && user?.email) {
    const localPart = user.email.split('@')[0] || '';
    const parts = localPart.split(/[._-]+/).filter(Boolean);
    const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
    first = cap(parts[0] || '');
    last = cap(parts.slice(1).join(' '));
  }

  return { first, last };
}

// Supabase-backed replacement for base44.auth.*. Returns Base44-User-shaped
// objects so AuthContext and every consumer keep working unchanged.
const supabaseAuth = {
  async me() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw { status: 401 };
    const { first, last } = deriveName(user);
    return {
      id: user.id,
      email: user.email,
      first_name: first,
      last_name: last,
      full_name: `${first} ${last}`.trim(),
      role: 'admin',
      is_active: true,
      profile_completed: true,
      tab_access: [],
      profile_picture_url: null,
    };
  },

  async logout(redirect) {
    await supabase.auth.signOut();
    if (redirect) {
      window.location.assign('/');
    }
  },

  redirectToLogin() {
    window.location.assign('/');
  },

  async updateMe(_data) {
    // No-op for now — profile writes are not yet ported to Supabase.
    return {};
  },
};

// Backend functions are not yet ported to Supabase. Warn loudly and return a
// Base44-shaped { data: null } so callers degrade gracefully instead of crashing.
const supabaseFunctions = {
  invoke: async (name) => {
    console.warn(`[strangler] backend function '${name}' not yet ported to Supabase; returning {data:null}`);
    return { data: null };
  },
};

export const base44 = new Proxy(base44Client, {
  get(target, prop, receiver) {
    if (prop === 'entities') return supabaseEntities;
    if (prop === 'auth') return supabaseAuth;
    if (prop === 'functions') return supabaseFunctions;
    return Reflect.get(target, prop, receiver);
  },
});
