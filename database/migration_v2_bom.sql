-- =============================================================================
-- Alur Hybrid POS v2 Migration Script (Existing Supabase Databases)
-- Run this script in Supabase SQL Editor on existing v1 databases,
-- THEN re-run `database/functions.sql` to update/install all RPCs.
-- =============================================================================

-- 1. Upgrade `products` table
alter table products
  add column if not exists barcode varchar(64),
  add column if not exists inventory_mode text not null default 'DIRECT';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'products_inventory_mode_check'
  ) then
    alter table products
      add constraint products_inventory_mode_check
      check (inventory_mode in ('DIRECT','RECIPE','NONE'));
  end if;
end $$;

create index if not exists idx_products_barcode
  on products(branch_id, barcode)
  where barcode is not null and is_active;

-- 2. Upgrade `transactions` & `transaction_items` tables
alter table transactions drop constraint if exists transactions_payment_method_check;
alter table transactions add constraint transactions_payment_method_check
  check (payment_method in ('CASH','QRIS','TRANSFER','QRIS_SIM'));

alter table transaction_items
  add column if not exists item_note text,
  add column if not exists modifiers jsonb not null default '[]';

-- 3. Upgrade `stock_movements` table (add WASTE, total_cost, business_date)
alter table stock_movements
  add column if not exists total_cost bigint not null default 0 check (total_cost >= 0),
  add column if not exists business_date date not null default wib_date(now());

alter table stock_movements drop constraint if exists stock_movements_movement_type_check;
alter table stock_movements add constraint stock_movements_movement_type_check
  check (movement_type in ('SALE','VOID_RETURN','RESTOCK','WASTE','ADJUSTMENT','TRANSFER_OUT','TRANSFER_IN','IMPORT'));

create index if not exists idx_mov_branch_date
  on stock_movements(branch_id, business_date)
  where movement_type = 'WASTE';

-- 4. Upgrade `import_jobs` table enum
alter table import_jobs drop constraint if exists import_jobs_import_type_check;
alter table import_jobs add constraint import_jobs_import_type_check
  check (import_type in ('SALES','PRODUCTS','EXPENSES','INGREDIENTS'));

-- 5. Drop old 2-arg void_sale overload before installing 3-arg default signature
drop function if exists void_sale(uuid, text);

-- 6. Create new Hybrid POS v2 tables
create table if not exists ingredients (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  sku varchar(50) not null,
  name varchar(150) not null,
  category varchar(80) not null default 'Bahan Utama',
  base_unit text not null default 'g' check (base_unit in ('g','ml','pcs')),
  purchase_unit varchar(40),
  conversion_factor numeric(12,2) not null default 1 check (conversion_factor > 0),
  current_stock numeric(12,2) not null default 0 check (current_stock >= 0),
  min_stock_alert numeric(12,2) not null default 0 check (min_stock_alert >= 0),
  cost_per_1000_units bigint not null default 0 check (cost_per_1000_units >= 0),
  is_active boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (branch_id, sku)
);
create index if not exists idx_ingredients_branch on ingredients(branch_id) where is_active;

create table if not exists product_recipes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  ingredient_id uuid not null references ingredients(id) on delete restrict,
  quantity_needed numeric(12,2) not null check (quantity_needed > 0),
  created_at timestamptz not null default now(),
  unique (product_id, ingredient_id)
);
create index if not exists idx_recipes_product on product_recipes(product_id);
create index if not exists idx_recipes_ingredient on product_recipes(ingredient_id);

create table if not exists product_modifiers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  name varchar(100) not null,
  extra_price bigint not null default 0 check (extra_price >= 0),
  ingredient_id uuid references ingredients(id) on delete set null,
  quantity_needed numeric(12,2) not null default 0 check (quantity_needed >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists idx_modifiers_product on product_modifiers(product_id) where is_active;

create table if not exists ingredient_movements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete restrict,
  ingredient_id uuid not null references ingredients(id) on delete restrict,
  movement_type text not null check (movement_type in
    ('SALE','VOID_RETURN','RESTOCK','WASTE','ADJUSTMENT','TRANSFER_OUT','TRANSFER_IN','IMPORT')),
  quantity_change numeric(12,2) not null,
  stock_after numeric(12,2) not null check (stock_after >= 0),
  total_cost bigint not null default 0 check (total_cost >= 0),
  business_date date not null default wib_date(now()),
  reference_type text,
  reference_id uuid,
  note text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index if not exists idx_ing_mov_ingredient on ingredient_movements(ingredient_id, created_at desc);
create index if not exists idx_ing_mov_branch_date on ingredient_movements(branch_id, business_date);

create table if not exists ingredient_transfers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  from_branch_id uuid not null references branches(id),
  to_branch_id uuid not null references branches(id),
  from_ingredient_id uuid not null references ingredients(id),
  to_ingredient_id uuid not null references ingredients(id),
  quantity numeric(12,2) not null check (quantity > 0),
  status text not null default 'COMPLETED' check (status in ('COMPLETED','CANCELLED')),
  source_recommendation_id uuid,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  check (from_branch_id <> to_branch_id)
);

-- 7. Enable RLS & Grants
alter table ingredients enable row level security;
alter table product_recipes enable row level security;
alter table product_modifiers enable row level security;
alter table ingredient_movements enable row level security;
alter table ingredient_transfers enable row level security;

grant update (sku, barcode, name, category, inventory_mode, cost_price, selling_price, min_stock_alert, aliases, is_active, updated_at) on products to authenticated;
grant select, insert on import_jobs to authenticated;

grant select, insert, delete on ingredients to authenticated;
grant update (sku, name, category, base_unit, purchase_unit, conversion_factor, min_stock_alert, cost_per_1000_units, is_active, updated_at) on ingredients to authenticated;

grant select, insert, update, delete on product_recipes to authenticated;
grant select, insert, update, delete on product_modifiers to authenticated;
grant select on ingredient_movements to authenticated;
grant select on ingredient_transfers to authenticated;

drop policy if exists import_jobs_insert on import_jobs;
create policy import_jobs_insert on import_jobs for insert with check (
  org_id = auth_org_id() and auth_role() = 'OWNER'
);

drop policy if exists ingredients_select on ingredients;
create policy ingredients_select on ingredients for select using (
  org_id = auth_org_id() and (auth_role() = 'OWNER' or branch_id = auth_branch_id())
);
drop policy if exists ingredients_insert on ingredients;
create policy ingredients_insert on ingredients for insert with check (
  org_id = auth_org_id() and auth_role() = 'OWNER'
);
drop policy if exists ingredients_update on ingredients;
create policy ingredients_update on ingredients for update using (
  org_id = auth_org_id() and auth_role() = 'OWNER'
) with check (
  org_id = auth_org_id() and auth_role() = 'OWNER'
);
drop policy if exists ingredients_delete on ingredients;
create policy ingredients_delete on ingredients for delete using (
  org_id = auth_org_id() and auth_role() = 'OWNER'
);

drop policy if exists product_recipes_select on product_recipes;
create policy product_recipes_select on product_recipes for select using (
  org_id = auth_org_id() and (auth_role() = 'OWNER' or branch_id = auth_branch_id())
);
drop policy if exists product_recipes_insert on product_recipes;
create policy product_recipes_insert on product_recipes for insert with check (
  org_id = auth_org_id() and auth_role() = 'OWNER'
);
drop policy if exists product_recipes_update on product_recipes;
create policy product_recipes_update on product_recipes for update using (
  org_id = auth_org_id() and auth_role() = 'OWNER'
) with check (
  org_id = auth_org_id() and auth_role() = 'OWNER'
);
drop policy if exists product_recipes_delete on product_recipes;
create policy product_recipes_delete on product_recipes for delete using (
  org_id = auth_org_id() and auth_role() = 'OWNER'
);

drop policy if exists product_modifiers_select on product_modifiers;
create policy product_modifiers_select on product_modifiers for select using (
  org_id = auth_org_id() and (auth_role() = 'OWNER' or branch_id = auth_branch_id())
);
drop policy if exists product_modifiers_insert on product_modifiers;
create policy product_modifiers_insert on product_modifiers for insert with check (
  org_id = auth_org_id() and auth_role() = 'OWNER'
);
drop policy if exists product_modifiers_update on product_modifiers;
create policy product_modifiers_update on product_modifiers for update using (
  org_id = auth_org_id() and auth_role() = 'OWNER'
) with check (
  org_id = auth_org_id() and auth_role() = 'OWNER'
);
drop policy if exists product_modifiers_delete on product_modifiers;
create policy product_modifiers_delete on product_modifiers for delete using (
  org_id = auth_org_id() and auth_role() = 'OWNER'
);

drop policy if exists ingredient_movements_select on ingredient_movements;
create policy ingredient_movements_select on ingredient_movements for select using (
  org_id = auth_org_id() and (auth_role() = 'OWNER' or branch_id = auth_branch_id())
);

drop policy if exists ingredient_transfers_select on ingredient_transfers;
create policy ingredient_transfers_select on ingredient_transfers for select using (
  org_id = auth_org_id()
  and (auth_role() = 'OWNER'
       or from_branch_id = auth_branch_id()
       or to_branch_id = auth_branch_id())
);
