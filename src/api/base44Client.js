import { createClient } from '@base44/sdk';
import { appParams } from '@/lib/app-params';
import { supabase } from '@/lib/supabaseClient';
import { makeSupabaseEntities, mapEntityRead, mapEntityWrite } from '@/api/supabaseEntities';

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

// The `User` Base44 entity is backed by the Supabase `user_profile` table.
// Keep this table name in sync with ENTITY_ALIASES in supabaseEntities.js.
const USER_PROFILE_TABLE = 'user_profile';

// Supabase-backed replacement for base44.auth.*. Returns Base44-User-shaped
// objects so AuthContext and every consumer keep working unchanged. Profile
// identity (name, photo, role, active) lives in the `user_profile` row, mapped
// to/from the Base44 shape via the shared mapEntityRead/mapEntityWrite helpers.
const supabaseAuth = {
  async me() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw { status: 401 };

    // Fetch the caller's profile row; self-provision a minimal row the first
    // time an authenticated user without a profile signs in.
    let { data: row, error } = await supabase
      .from(USER_PROFILE_TABLE)
      .select('*')
      .eq('id', user.id)
      .maybeSingle();
    if (error) throw error;

    if (!row) {
      const { data: created, error: insertError } = await supabase
        .from(USER_PROFILE_TABLE)
        .insert({ id: user.id, email: user.email, role: 'staff' })
        .select()
        .single();
      if (insertError) throw insertError;
      row = created;
    }

    const profile = mapEntityRead(USER_PROFILE_TABLE, row);
    return {
      id: user.id,
      email: user.email,
      first_name: profile.first_name || '',
      last_name: profile.last_name || '',
      full_name: profile.full_name,
      role: profile.role || 'staff',
      is_active: profile.is_active ?? true,
      profile_completed: true,
      tab_access: [],
      profile_picture_url: profile.profile_picture_url ?? null,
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

  async updateMe(data) {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw { status: 401 };
    const patch = mapEntityWrite(USER_PROFILE_TABLE, data);
    const { data: updated, error } = await supabase
      .from(USER_PROFILE_TABLE)
      .update(patch)
      .eq('id', user.id)
      .select()
      .single();
    if (error) throw error;
    return mapEntityRead(USER_PROFILE_TABLE, updated);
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
