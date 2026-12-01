-- =============================================================================
-- Alur v3 Migration Script: Vendors, Auto-Restock PO Approval, & Morning WA
-- Run AFTER `migration_v2_bom.sql`, THEN re-run `database/functions.sql`.
-- =============================================================================

-- 1. Owner Morning WhatsApp settings on `organizations`
alter table organizations
  add column if not exists owner_whatsapp varchar(30),
  add column if not exists wa_morning_enabled boolean not null default false,
  add column if not exists last_wa_briefing_date date;

-- 2. Master `vendors` table
create table if not exists vendors (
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
create index if not exists idx_vendors_org on vendors(org_id) where is_active;

-- 3. Link `products` & `ingredients` to default vendor + MOQ
alter table products
  add column if not exists vendor_id uuid references vendors(id) on delete set null,
  add column if not exists min_order_qty int not null default 1 check (min_order_qty > 0);

alter table ingredients
  add column if not exists vendor_id uuid references vendors(id) on delete set null,
  add column if not exists min_order_qty numeric(12,2) not null default 1 check (min_order_qty > 0);

-- 4. Purchase Orders & Purchase Order Items
create table if not exists purchase_orders (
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
create index if not exists idx_po_org_status on purchase_orders(org_id, status, created_at desc);
create index if not exists idx_po_branch_status on purchase_orders(branch_id, status);

create table if not exists purchase_order_items (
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
create index if not exists idx_po_items_po on purchase_order_items(po_id);

-- 5. RLS & Grants
alter table vendors enable row level security;
alter table purchase_orders enable row level security;
alter table purchase_order_items enable row level security;

grant update (owner_whatsapp, wa_morning_enabled, last_wa_briefing_date) on organizations to authenticated;
grant update (sku, barcode, name, category, inventory_mode, cost_price, selling_price, min_stock_alert, vendor_id, min_order_qty, aliases, is_active, updated_at) on products to authenticated;
grant update (sku, name, category, base_unit, purchase_unit, conversion_factor, min_stock_alert, cost_per_1000_units, vendor_id, min_order_qty, is_active, updated_at) on ingredients to authenticated;

grant select, insert, update, delete on vendors to authenticated;
grant select on purchase_orders to authenticated;
grant update (wa_delivery_mode, wa_sent_at) on purchase_orders to authenticated;
grant select on purchase_order_items to authenticated;

drop policy if exists organizations_update on organizations;
create policy organizations_update on organizations for update using (
  id = auth_org_id() and auth_role() = 'OWNER'
) with check (
  id = auth_org_id() and auth_role() = 'OWNER'
);

drop policy if exists vendors_select on vendors;
create policy vendors_select on vendors for select using (org_id = auth_org_id());
drop policy if exists vendors_insert on vendors;
create policy vendors_insert on vendors for insert with check (org_id = auth_org_id() and auth_role() = 'OWNER');
drop policy if exists vendors_update on vendors;
create policy vendors_update on vendors for update using (org_id = auth_org_id() and auth_role() = 'OWNER') with check (org_id = auth_org_id() and auth_role() = 'OWNER');
drop policy if exists vendors_delete on vendors;
create policy vendors_delete on vendors for delete using (org_id = auth_org_id() and auth_role() = 'OWNER');

drop policy if exists purchase_orders_select on purchase_orders;
create policy purchase_orders_select on purchase_orders for select using (
  org_id = auth_org_id() and (auth_role() = 'OWNER' or branch_id = auth_branch_id())
);
drop policy if exists purchase_orders_update on purchase_orders;
create policy purchase_orders_update on purchase_orders for update using (
  org_id = auth_org_id() and auth_role() = 'OWNER'
) with check (
  org_id = auth_org_id() and auth_role() = 'OWNER'
);

drop policy if exists purchase_order_items_select on purchase_order_items;
create policy purchase_order_items_select on purchase_order_items for select using (org_id = auth_org_id());
