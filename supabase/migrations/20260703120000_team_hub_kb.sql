-- Team Hub — Knowledge Base (Phase 1).
--
-- An internal knowledge base: staff read quick-reference guides / SOPs and
-- acknowledge they've read them; admins author/edit articles. Three tables:
--   kb_category        — grouping (Financial, How-To / SOPs, Your Role, …)
--   kb_article         — the articles (markdown body, role targeting, versioning)
--   kb_acknowledgment  — one row per (article, user, article_version) read receipt
--
-- RUN THIS IN THE SUPABASE SQL EDITOR FIRST — before publishing the frontend.
-- The /team-hub pages and the acknowledge action will error if these tables /
-- the kb-images storage bucket don't exist yet.
--
-- RLS mirrors the permissive authenticated pattern used elsewhere in this
-- schema: RLS enabled, a single `authenticated_all` policy with qual = true.
-- Article visibility / admin-editor gating is enforced app-side (permissions.js),
-- consistent with the rest of the app.
--
-- Idempotent: safe to re-run.

-- 1. kb_category --------------------------------------------------------------
create table if not exists public.kb_category (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  slug        text not null unique,
  description text,
  parent_id   uuid references public.kb_category(id),  -- allows subcategories later
  sort_order  int not null default 0,
  created_at  timestamptz default now()
);

-- 2. kb_article ---------------------------------------------------------------
create table if not exists public.kb_article (
  id                       uuid primary key default gen_random_uuid(),
  category_id              uuid not null references public.kb_category(id),
  title                    text not null,
  slug                     text not null unique,
  body_markdown            text not null,
  target_roles             text[] not null default '{}',   -- empty array = visible-priority for all roles
  version                  int not null default 1,
  status                   text not null default 'published',  -- 'draft' | 'published' | 'archived'
  pinned                   boolean not null default false,
  requires_acknowledgment  boolean not null default true,
  created_by               uuid references public.user_profile(id),
  updated_by               uuid references public.user_profile(id),
  created_at               timestamptz default now(),
  updated_at               timestamptz default now()
);

-- Landing reads filter by status and category and sort pinned-first; index them.
create index if not exists kb_article_category_idx on public.kb_article (category_id);
create index if not exists kb_article_status_idx   on public.kb_article (status);

-- 3. kb_acknowledgment --------------------------------------------------------
create table if not exists public.kb_acknowledgment (
  id              uuid primary key default gen_random_uuid(),
  article_id      uuid not null references public.kb_article(id),
  user_id         uuid not null references public.user_profile(id),
  article_version int not null,
  acknowledged_at timestamptz not null default now(),
  unique (article_id, user_id, article_version)
);

-- The article page reads "has THIS user acked THIS article at THIS version?"
-- and admins read "who acked this article at the current version?"; index both.
create index if not exists kb_acknowledgment_article_idx on public.kb_acknowledgment (article_id);
create index if not exists kb_acknowledgment_user_idx    on public.kb_acknowledgment (user_id);

-- 4. RLS — permissive authenticated pattern (authenticated_all, qual = true) ---
alter table public.kb_category      enable row level security;
alter table public.kb_article       enable row level security;
alter table public.kb_acknowledgment enable row level security;

drop policy if exists authenticated_all on public.kb_category;
create policy authenticated_all on public.kb_category
  for all to authenticated using (true) with check (true);

drop policy if exists authenticated_all on public.kb_article;
create policy authenticated_all on public.kb_article
  for all to authenticated using (true) with check (true);

drop policy if exists authenticated_all on public.kb_acknowledgment;
create policy authenticated_all on public.kb_acknowledgment
  for all to authenticated using (true) with check (true);

-- 5. Storage bucket for article images ----------------------------------------
-- Public read (images render from public URLs via getPublicFileUrl), authenticated
-- write (admins upload from the editor via the anon client). If your project
-- forbids the app role from writing to storage.buckets/storage.objects policies,
-- create the bucket + policies from Dashboard → Storage instead (see PR notes).
insert into storage.buckets (id, name, public)
values ('kb-images', 'kb-images', true)
on conflict (id) do nothing;

drop policy if exists "kb_images_public_read" on storage.objects;
create policy "kb_images_public_read" on storage.objects
  for select using (bucket_id = 'kb-images');

drop policy if exists "kb_images_authenticated_write" on storage.objects;
create policy "kb_images_authenticated_write" on storage.objects
  for insert to authenticated with check (bucket_id = 'kb-images');

drop policy if exists "kb_images_authenticated_update" on storage.objects;
create policy "kb_images_authenticated_update" on storage.objects
  for update to authenticated using (bucket_id = 'kb-images') with check (bucket_id = 'kb-images');

drop policy if exists "kb_images_authenticated_delete" on storage.objects;
create policy "kb_images_authenticated_delete" on storage.objects
  for delete to authenticated using (bucket_id = 'kb-images');

-- 6. Seed data ----------------------------------------------------------------
-- Categories (idempotent on slug).
insert into public.kb_category (name, slug, description, sort_order) values
  ('Financial',       'financial',    'Expense coding, billing, and money-movement quick references.', 1),
  ('How-To / SOPs',   'how-to-sops',  'Step-by-step standard operating procedures.',                   2),
  ('Your Role',       'your-role',    'Role-specific guides and responsibilities.',                    3)
on conflict (slug) do nothing;

-- Article 1 — Expense Coding Quick Reference (Financial, pinned).
insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select
  c.id,
  'Expense Coding Quick Reference',
  'expense-coding-quick-reference',
  $md$# Expense Coding Quick Reference

**One-line rule:** Fabric or personal care → **110**. Cleans the house → **220**. Washes the fabric → **230**. Hard goods you'd keep for years → **225** (over $2,500 → **226**). Food → **100**. Resident pays us back → **960**.

## 110 – Resident Supplies (soft goods + personal care)
Bed linens (sheets, pillowcases, blankets, comforters, mattress protectors), towels and washcloths, tablecloths, cloth napkins, placemats, toiletries (soap, shampoo, body wash, lotion, toothpaste, toothbrushes), incontinence supplies (briefs, pads, wipes, personal-care gloves), grooming items (razors, combs, nail clippers), pillows.
*Rule: all fabric and all personal-care consumables go here, even if house-owned.*

## 220 – Cleaning & Janitorial (consumables that clean the building)
Disinfectant, bleach, all-purpose cleaner, glass cleaner, mops, brooms, buckets, scrub brushes, trash bags and liners, paper towels, toilet paper, facial tissue, air fresheners, dish soap, dishwasher detergent, hired cleaning services.

## 230 – Laundry & Linen (washing, not the fabric itself)
Laundry detergent, fabric softener, dryer sheets, laundry bleach, laundry bags and hampers, outside laundry/linen service fees. (Washer/dryer *repair* is 210 Maintenance.)

## 225 – Small Equipment & Furnishings (durable hard goods under $2,500)
Dishes, plates, bowls, cups, glasses, silverware, pots and pans, cookware, kitchen utensils, small appliances (microwave, toaster, coffee maker, blender, vacuum), lamps, chairs, side tables, shelving, wall décor, fans, space heaters, shower chairs, grab bars, trash cans (the cans — liners are 220).

## 226 – Capital Equipment (any single item over $2,500)
Commercial fridge/freezer, washer/dryer purchased as a set, furniture packages, generators.

## 100 – Food & Groceries
All food and beverages for residents and the house kitchen.

## 960 – Reimbursable – Resident (we front it, the resident pays it back)
Personal medication co-pays, personal clothing purchases, haircuts/salon, personal phone — anything a specific resident or their family will repay. **Not an expense** — it must be billed back.$md$,
  array['accounting_manager','resident_services_coordinator','office_manager','executive_director','home_director','home_admin'],
  true,
  true,
  'published'
from public.kb_category c
where c.slug = 'financial'
on conflict (slug) do nothing;

-- Article 2 — Intercompany Transfers (ICT) — How and When (How-To / SOPs, pinned).
insert into public.kb_article
  (category_id, title, slug, body_markdown, target_roles, pinned, requires_acknowledgment, status)
select
  c.id,
  'Intercompany Transfers (ICT) — How and When',
  'intercompany-transfers-sop',
  $md$# Intercompany Transfers (ICT) — How and When

## What this does (and does not do)
An Intercompany Transfer records that money which landed in the **wrong LLC's** bank account should pay a specific resident's open invoice at the **correct LLC**. It does **not** move real cash. It creates the record and instruction, puts a **collections hold** on that invoice (so it won't nag while funds are in transit), and logs everything. Real money moves in the bank; this tracks it.

## Steps
1. Go to **Bank Activity → Intercompany Transfers** (left nav), or open from the resident's **Billing tab**.
2. Click **New Intercompany Transfer** (top-right).
3. Fill the fields:
   - **From LLC (paid)** — the LLC whose account wrongly received the money.
   - **To LLC (owes)** — the LLC the money should have gone to (the resident's LLC).
   - **Resident** — pick the resident (locked already if you started from their Billing tab).
   - **Target Invoice** — the open invoice this money pays. Only open/overdue invoices with a balance appear.
   - **Amount** — defaults to the invoice balance; adjust if the deposit was different.
   - **Expected By** — the date you expect the cash to actually move. Required.
   - **Reference** — auto-fills as "ICT [invoice#] [lastname]"; leave it.
   - **Reason / Notes** — write why, e.g. "MC paid into LLC-0004, belongs to LLC-0001."
4. **Submit.** This creates the pending transfer, holds the invoice from collections, and logs it.
5. The transfer now shows on **Intercompany Transfers → Pending** and as a count on the Bank Activity Hub tile. It also appears on the **Office Manager's "My Follow-Ups"** dashboard widget with what to move, from/to, and amount.

## Who does what
1. **Accountant or RSC** creates the transfer (steps above).
2. **Office Manager** physically moves the money in the bank, then clicks **Mark Transferred** on the pending row and enters the date the transfer was initiated and the date the bank says funds will land.
3. When funds hit the correct account, **Accountant or RSC** opens the transfer and clicks **Confirm**. Confirming automatically posts the held payment against the target invoice.

## Rules and edge cases
- **One transfer = one invoice.** If a single deposit covers several residents, create several transfers — one per resident's invoice — never one lump transfer.
- Only **pending** transfers can be edited.
- A reason category is required; pick the closest match or use "Add reason."$md$,
  array['accounting_manager','resident_services_coordinator','office_manager','executive_director'],
  true,
  true,
  'published'
from public.kb_category c
where c.slug = 'how-to-sops'
on conflict (slug) do nothing;
