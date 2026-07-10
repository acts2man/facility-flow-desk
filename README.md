# Sacramento Senior Care CRM

A Senior Care / RCFE Operations & Finance CRM for a multi-facility, multi-LLC senior care organization.

> **Stack:** React + Tailwind CSS + shadcn/ui frontend, **Supabase (Postgres)** data layer, built and deployed via **Lovable**.
> _(Base44 is **retired** — the app no longer runs on it. See `CLAUDE.md` §0 for details.)_

**Live site:** https://sacseniorcarecrm.com

## View & edit your app

This project is built with [Lovable](https://lovable.dev). You can view and edit the app there, or work locally against this repository and let Lovable sync from GitHub.

## Edit the code locally

Any change pushed to `main` is synced by Lovable and rebuilt.

**Prerequisites**

1. Clone the repository using the project's Git URL.
2. Navigate to the project directory.
3. Install dependencies: `npm install`
4. Run the app: `npm run dev`

The Supabase client (URL + public anon key) is configured in `src/lib/supabaseClient.js`, so no `.env.local` is required for local development against the Supabase backend.

**Backend notes**

- The data layer is **Supabase (Postgres)**, accessed through `src/api/supabaseEntities.js`.
- `@/api/base44Client` is a **legacy alias** — `base44.entities.*` / `base44.auth.*` / `base44.functions.*` calls are routed to Supabase (entities, Supabase Auth, and Supabase RPC/Edge Functions). The `base44` name is historical; the backend is Supabase.

## Publish your changes

Changes go live via **Lovable**: merge to `main` on GitHub, then Lovable syncs the commit, rebuilds, and publishes. **Merging alone does not update the live site** — it is live only after Publish/Update in Lovable.

## Docs & support

- Project briefing for contributors and AI agents: [`CLAUDE.md`](CLAUDE.md)
- Lovable documentation: https://docs.lovable.dev
- Supabase documentation: https://supabase.com/docs
