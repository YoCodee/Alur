-- =============================================================================
-- Alur v4 Migration: POS Shifts (Buka/Tutup Shift, Blind Cash Count, Kas Laci)
-- Idempotent upgrade script for existing Supabase databases.
-- Run AFTER migration_v3_vendor_wa.sql, then re-run database/functions.sql.
-- =============================================================================

create table if not exists pos_shifts (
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

create unique index if not exists uq_pos_shifts_one_open_per_branch
  on pos_shifts(branch_id) where status = 'OPEN';
create index if not exists idx_pos_shifts_org_date
  on pos_shifts(org_id, business_date desc, opened_at desc);
create index if not exists idx_pos_shifts_branch_status
  on pos_shifts(branch_id, status, opened_at desc);

create table if not exists shift_cash_movements (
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

create index if not exists idx_shift_cash_movements_shift
  on shift_cash_movements(shift_id, created_at desc);

alter table transactions
  add column if not exists shift_id uuid references pos_shifts(id) on delete set null;

create index if not exists idx_tx_shift
  on transactions(shift_id) where shift_id is not null;

-- RLS & Grants (write strictly via SECURITY DEFINER RPCs)
alter table pos_shifts enable row level security;
alter table shift_cash_movements enable row level security;

grant select on pos_shifts to authenticated;
grant select on shift_cash_movements to authenticated;

do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'pos_shifts' and policyname = 'pos_shifts_select') then
    create policy pos_shifts_select on pos_shifts for select using (
      org_id = auth_org_id()
      and (auth_role() = 'OWNER' or branch_id = auth_branch_id())
    );
  end if;

  if not exists (select 1 from pg_policies where tablename = 'shift_cash_movements' and policyname = 'shift_cash_movements_select') then
    create policy shift_cash_movements_select on shift_cash_movements for select using (
      org_id = auth_org_id()
      and (auth_role() = 'OWNER' or branch_id = auth_branch_id())
    );
  end if;
end $$;
