-- =============================================================================
-- BizPulse: schema.sql
-- Run this FIRST, then functions.sql, then rls.sql.
-- All monetary columns use BIGINT (whole rupiah, no decimals) per D4.
-- All business dates use Asia/Jakarta (WIB) per D5.
-- =============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- WIB helper (STABLE; used in triggers, not in generated columns)
-- ---------------------------------------------------------------------------
create or replace function wib_date(ts timestamptz) returns date
language sql stable as $$ select (ts at time zone 'Asia/Jakarta')::date $$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name varchar(120) not null,
  is_demo boolean not null default false,
  owner_whatsapp varchar(30),
  wa_morning_enabled boolean not null default false,
  last_wa_briefing_date date,
  created_at timestamptz not null default now()
);

create table vendors (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  name varchar(120) not null,
  contact_person varchar(100),
  whatsapp_number varchar(30) not null,
  category varchar(80) not null default 'Umum',
  lead_time_days int not null default 1 check (lead_time_days >= 0),
  notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_vendors_org on vendors(org_id) where is_active;

create table branches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  name varchar(100) not null,
  location text not null,
  daily_target bigint not null default 0 check (daily_target >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, name)
);

create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  org_id uuid not null references organizations(id) on delete cascade,
  full_name varchar(100) not null,
  role text not null check (role in ('OWNER','CASHIER')),
  branch_id uuid references branches(id) on delete set null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (role = 'OWNER' or branch_id is not null)
);

create table products (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  sku varchar(50) not null,
  barcode varchar(64),
  name varchar(150) not null,
  category varchar(80) not null,
  inventory_mode text not null default 'DIRECT' check (inventory_mode in ('DIRECT','RECIPE','NONE')),
  cost_price bigint not null check (cost_price >= 0),
  selling_price bigint not null check (selling_price >= 0),
  stock int not null default 0 check (stock >= 0),
  min_stock_alert int not null default 10 check (min_stock_alert >= 0),
  vendor_id uuid references vendors(id) on delete set null,
  min_order_qty int not null default 1 check (min_order_qty > 0),
  aliases text[] not null default '{}',
  is_active boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (branch_id, sku)
);
create index idx_products_branch on products(branch_id) where is_active;
create index idx_products_barcode on products(branch_id, barcode) where barcode is not null and is_active;

create table pos_shifts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  opened_by uuid not null references auth.users(id),
  opened_by_name varchar(120) not null,
  closed_by uuid references auth.users(id),
  closed_by_name varchar(120),
  shift_label varchar(60) not null default 'Shift Pagi',
  status text not null default 'OPEN' check (status in ('OPEN','CLOSED')),
  business_date date not null,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  opening_cash bigint not null default 0 check (opening_cash >= 0),
  expected_cash bigint,
  actual_cash bigint check (actual_cash is null or actual_cash >= 0),
  cash_difference bigint,
  total_cash_sales bigint not null default 0 check (total_cash_sales >= 0),
  total_qris_sales bigint not null default 0 check (total_qris_sales >= 0),
  total_transfer_sales bigint not null default 0 check (total_transfer_sales >= 0),
  total_void_amount bigint not null default 0 check (total_void_amount >= 0),
  total_transactions int not null default 0 check (total_transactions >= 0),
  total_void_count int not null default 0 check (total_void_count >= 0),
  total_cash_in bigint not null default 0 check (total_cash_in >= 0),
  total_cash_out bigint not null default 0 check (total_cash_out >= 0),
  notes text,
  created_at timestamptz not null default now()
);
create unique index uq_pos_shifts_one_open_per_branch on pos_shifts(branch_id) where status = 'OPEN';
create index idx_pos_shifts_org_date on pos_shifts(org_id, business_date desc, opened_at desc);
create index idx_pos_shifts_branch_status on pos_shifts(branch_id, status, opened_at desc);

create table shift_cash_movements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  shift_id uuid not null references pos_shifts(id) on delete cascade,
  movement_type text not null check (movement_type in ('CASH_IN','CASH_OUT')),
  amount bigint not null check (amount > 0),
  reason text not null,
  created_by uuid references auth.users(id),
  created_by_name varchar(120),
  created_at timestamptz not null default now()
);
create index idx_shift_cash_movements_shift on shift_cash_movements(shift_id, created_at desc);

create table transactions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete restrict,
  shift_id uuid references pos_shifts(id) on delete set null,
  created_by uuid references auth.users(id),
  client_tx_id uuid,
  transaction_date timestamptz not null default now(),
  business_date date not null,                       -- filled by trigger (WIB)
  input_method text not null default 'MANUAL' check (input_method in ('MANUAL','VOICE','IMPORT','DEMO')),
  payment_method text not null default 'CASH' check (payment_method in ('CASH','QRIS','TRANSFER','QRIS_SIM')),
  status text not null default 'COMPLETED' check (status in ('COMPLETED','VOID')),
  total_revenue bigint not null default 0 check (total_revenue >= 0),
  total_cogs bigint not null default 0 check (total_cogs >= 0),
  gross_profit bigint generated always as (total_revenue - total_cogs) stored,
  voice_transcript text,
  voided_at timestamptz,
  voided_by uuid references auth.users(id),
  void_reason text,
  created_at timestamptz not null default now()
);
create unique index uq_tx_client on transactions(branch_id, client_tx_id) where client_tx_id is not null;
create index idx_tx_branch_date on transactions(branch_id, business_date);
create index idx_tx_org_date on transactions(org_id, business_date);
create index idx_tx_shift on transactions(shift_id) where shift_id is not null;

create table transaction_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete restrict,
  transaction_id uuid not null references transactions(id) on delete cascade,
  product_id uuid not null references products(id) on delete restrict,
  product_name varchar(150) not null,                -- snapshot
  quantity int not null check (quantity > 0),
  unit_cost bigint not null check (unit_cost >= 0),
  unit_price bigint not null check (unit_price >= 0),
  subtotal bigint generated always as (quantity * unit_price) stored,
  item_note text,
  modifiers jsonb not null default '[]'
);
create index idx_items_tx on transaction_items(transaction_id);
create index idx_items_product on transaction_items(product_id);

create table expenses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete restrict,
  created_by uuid references auth.users(id),
  expense_date date not null default wib_date(now()),
  category text not null check (category in
    ('Utilitas','Gaji','Sewa','Transportasi','Pemasaran','Perawatan','Perlengkapan Operasional','Lainnya')),
  description text not null,
  amount bigint not null check (amount > 0),
  input_method text not null default 'MANUAL' check (input_method in ('MANUAL','VOICE','IMPORT','DEMO')),
  voice_transcript text,
  is_anomaly boolean not null default false,
  anomaly_score numeric(6,2) not null default 0,
  anomaly_reason text,
  created_at timestamptz not null default now()
);
create index idx_exp_branch_date on expenses(branch_id, expense_date);

create table stock_movements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete restrict,
  product_id uuid not null references products(id) on delete restrict,
  movement_type text not null check (movement_type in
    ('SALE','VOID_RETURN','RESTOCK','WASTE','ADJUSTMENT','TRANSFER_OUT','TRANSFER_IN','IMPORT')),
  quantity_change int not null,                      -- signed (+/-)
  stock_after int not null check (stock_after >= 0),
  unit_cost bigint,                                  -- filled for RESTOCK / WASTE
  total_cost bigint not null default 0 check (total_cost >= 0),
  business_date date not null default wib_date(now()),
  reference_type text,                               -- 'TRANSACTION' | 'TRANSFER' | null
  reference_id uuid,
  note text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index idx_mov_product on stock_movements(product_id, created_at desc);
create index idx_mov_branch_date on stock_movements(branch_id, business_date) where movement_type = 'WASTE';

-- ---------------------------------------------------------------------------
-- Hybrid POS v2: Ingredients (Bahan Baku), Recipes (BOM), & Modifiers
-- ---------------------------------------------------------------------------

create table ingredients (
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
  vendor_id uuid references vendors(id) on delete set null,
  min_order_qty numeric(12,2) not null default 1 check (min_order_qty > 0),
  is_active boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (branch_id, sku)
);
create index idx_ingredients_branch on ingredients(branch_id) where is_active;

create table product_recipes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  ingredient_id uuid not null references ingredients(id) on delete restrict,
  quantity_needed numeric(12,2) not null check (quantity_needed > 0),
  created_at timestamptz not null default now(),
  unique (product_id, ingredient_id)
);
create index idx_recipes_product on product_recipes(product_id);
create index idx_recipes_ingredient on product_recipes(ingredient_id);

create table product_modifiers (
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
create index idx_modifiers_product on product_modifiers(product_id) where is_active;

create table ingredient_movements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete restrict,
  ingredient_id uuid not null references ingredients(id) on delete restrict,
  movement_type text not null check (movement_type in
    ('SALE','VOID_RETURN','RESTOCK','WASTE','ADJUSTMENT','TRANSFER_OUT','TRANSFER_IN','IMPORT')),
  quantity_change numeric(12,2) not null,            -- signed (+/-)
  stock_after numeric(12,2) not null check (stock_after >= 0),
  total_cost bigint not null default 0 check (total_cost >= 0),
  business_date date not null default wib_date(now()),
  reference_type text,                               -- 'TRANSACTION' | 'TRANSFER' | null
  reference_id uuid,
  note text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index idx_ing_mov_ingredient on ingredient_movements(ingredient_id, created_at desc);
create index idx_ing_mov_branch_date on ingredient_movements(branch_id, business_date);

create table ingredient_transfers (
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

create table stock_transfers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  from_branch_id uuid not null references branches(id),
  to_branch_id uuid not null references branches(id),
  from_product_id uuid not null references products(id),
  to_product_id uuid not null references products(id),
  quantity int not null check (quantity > 0),
  status text not null default 'COMPLETED' check (status in ('COMPLETED','CANCELLED')),
  source_recommendation_id uuid,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  check (from_branch_id <> to_branch_id)
);

-- ---------------------------------------------------------------------------
-- Vendor Auto-Restock & WhatsApp Purchase Orders (v3)
-- ---------------------------------------------------------------------------

create table purchase_orders (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  vendor_id uuid not null references vendors(id) on delete restrict,
  po_number varchar(40) not null,
  status text not null default 'ORDERED' check (status in ('ORDERED','RECEIVED','CANCELLED')),
  wa_delivery_mode text not null default 'CLICK_TO_CHAT' check (wa_delivery_mode in ('GATEWAY_API','CLICK_TO_CHAT','NONE')),
  wa_sent_at timestamptz,
  wa_message text,
  estimated_total bigint not null default 0 check (estimated_total >= 0),
  notes text,
  approved_by uuid references auth.users(id),
  received_by uuid references auth.users(id),
  received_at timestamptz,
  created_at timestamptz not null default now(),
  unique (org_id, po_number)
);
create index idx_po_org_status on purchase_orders(org_id, status, created_at desc);
create index idx_po_branch_status on purchase_orders(branch_id, status);

create table purchase_order_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  po_id uuid not null references purchase_orders(id) on delete cascade,
  item_type text not null check (item_type in ('PRODUCT','INGREDIENT')),
  product_id uuid references products(id) on delete set null,
  ingredient_id uuid references ingredients(id) on delete set null,
  item_name varchar(150) not null,
  order_qty numeric(12,2) not null check (order_qty > 0),
  order_unit varchar(40) not null default 'pcs',
  conversion_factor numeric(12,2) not null default 1 check (conversion_factor > 0),
  base_qty_equivalent numeric(12,2) not null check (base_qty_equivalent > 0),
  estimated_unit_cost bigint not null default 0 check (estimated_unit_cost >= 0),
  received_qty numeric(12,2),
  check (
    (item_type = 'PRODUCT' and product_id is not null)
    or (item_type = 'INGREDIENT' and ingredient_id is not null)
  )
);
create index idx_po_items_po on purchase_order_items(po_id);

create table forecasts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid not null references branches(id) on delete cascade,
  product_id uuid references products(id) on delete cascade,   -- null = branch revenue
  forecast_date date not null,
  predicted_value numeric(14,2) not null,
  lower_bound numeric(14,2) not null,
  upper_bound numeric(14,2) not null,
  model text not null,                               -- 'holt_winters_7' | 'seasonal_naive' | 'moving_avg'
  generated_on date not null default wib_date(now())
);
create index idx_fc_branch on forecasts(branch_id, generated_on, forecast_date);

create table ml_recommendations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid references branches(id) on delete cascade,    -- null = whole business
  briefing_date date not null default wib_date(now()),
  question_category text not null check (question_category in ('PROFIT','ATTENTION','ACTION')),
  rec_type text not null check (rec_type in
    ('ANOMALY_EXPENSE','REVENUE_DROP','STOCK_CRITICAL','RESTOCK','TRANSFER','HEALTH_SUMMARY')),
  severity text not null default 'INFO' check (severity in ('INFO','WARNING','CRITICAL')),
  title varchar(200) not null,
  description text not null,
  payload jsonb not null default '{}',               -- schema per rec_type in PRD §10.5
  predicted_value numeric(14,2),
  is_resolved boolean not null default false,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);
create index idx_rec_org_date on ml_recommendations(org_id, briefing_date);

create table import_jobs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid references branches(id),
  created_by uuid references auth.users(id),
  import_type text not null check (import_type in ('SALES','PRODUCTS','EXPENSES','INGREDIENTS')),
  file_name text not null,
  status text not null default 'COMPLETED' check (status in ('COMPLETED','FAILED')),
  total_rows int not null default 0,
  success_rows int not null default 0,
  error_rows int not null default 0,
  error_report jsonb not null default '[]',
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

-- Fill business_date from transaction_date (WIB)
create or replace function set_business_date() returns trigger language plpgsql as $$
begin
  new.business_date := wib_date(new.transaction_date);
  return new;
end $$;
create trigger trg_tx_business_date before insert or update of transaction_date on transactions
  for each row execute function set_business_date();

-- Enforce max 5 active branches per org
create or replace function enforce_branch_limit() returns trigger language plpgsql as $$
begin
  if (select count(*) from branches where org_id = new.org_id and is_active) >= 5 then
    raise exception 'BRANCH_LIMIT_REACHED';
  end if;
  return new;
end $$;
create trigger trg_branch_limit before insert on branches
  for each row execute function enforce_branch_limit();
