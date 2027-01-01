// Fake Supabase client for the send harness: rows and the docx come from globalThis.__fake.
export function createClient() {
  const F = (globalThis as any).__fake;
  const builder = (table: string) => {
    let mode = "select"; let payload: any = null;
    const b: any = {
      select: () => b, eq: () => b, in: () => b, is: () => b, order: () => b, limit: () => b,
      insert: (p: any) => { mode = "insert"; payload = p; F.inserts.push({ table, row: p }); return b; },
      update: (p: any) => { mode = "update"; payload = p; F.updates.push({ table, row: p }); return b; },
      maybeSingle: async () => ({ data: (F.tables[table] || [])[0] ?? null, error: null }),
      single: async () => ({ data: (F.tables[table] || [])[0] ?? { id: "x" }, error: null }),
      then: (res: any) => res(mode === "select" ? { data: F.tables[table] || [], error: null } : { data: null, error: null }),
    };
    return b;
  };
  return { from: builder, storage: { from: () => ({ download: async () => ({ data: new Blob([F.docx]), error: null }), upload: async () => ({ error: null }), getPublicUrl: () => ({ data: { publicUrl: "x" } }) }) } };
}
