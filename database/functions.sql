-- =============================================================================
-- BizPulse: functions.sql
-- Run AFTER schema.sql. All RPCs are SECURITY DEFINER with search_path = public.
-- Each RPC checks org_id and role internally (bypasses RLS).
-- Error codes are thrown as: raise exception 'CODE' or 'CODE:detail'.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Auth helpers
-- ---------------------------------------------------------------------------

create or replace function auth_org_id() returns uuid
language sql stable security definer set search_path = public as
$$ select org_id from profiles where id = auth.uid() and is_active $$;

create or replace function auth_role() returns text
language sql stable security definer set search_path = public as
$$ select role from profiles where id = auth.uid() and is_active $$;

create or replace function auth_branch_id() returns uuid
language sql stable security definer set search_path = public as
$$ select branch_id from profiles where id = auth.uid() and is_active $$;

-- ---------------------------------------------------------------------------
-- Internal helper: recalculate cost_price for RECIPE products
-- ---------------------------------------------------------------------------

create or replace function _recalc_product_recipe_cost(p_product_id uuid) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_mode text;
  v_cost bigint := 0;
begin
  select inventory_mode into v_mode from products where id = p_product_id;
  if v_mode = 'RECIPE' then
    select coalesce(round(sum((pr.quantity_needed * i.cost_per_1000_units) / 1000.0))::bigint, 0)
      into v_cost
      from product_recipes pr
      join ingredients i on i.id = pr.ingredient_id
     where pr.product_id = p_product_id;

    update products set cost_price = greatest(0, v_cost), updated_at = now()
     where id = p_product_id;
  end if;
  return v_cost;
end $$;

revoke all on function _recalc_product_recipe_cost(uuid) from public;

create or replace function _recalc_recipes_using_ingredient(p_ingredient_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_rec record;
begin
  for v_rec in
    select distinct pr.product_id
      from product_recipes pr
      join products p on p.id = pr.product_id
     where pr.ingredient_id = p_ingredient_id
       and p.inventory_mode = 'RECIPE'
  loop
    perform _recalc_product_recipe_cost(v_rec.product_id);
  end loop;
end $$;

revoke all on function _recalc_recipes_using_ingredient(uuid) from public;

-- ---------------------------------------------------------------------------
-- create_sale (Hybrid POS v2: DIRECT, RECIPE BOM + Modifiers, & NONE)
-- ---------------------------------------------------------------------------

create or replace function create_sale(
  p_branch_id uuid,
  p_items jsonb,                    -- [{"product_id":"<uuid>","quantity":2,"modifiers":["<uuid>"],"note":"..."}]
  p_payment_method text default 'CASH',
  p_input_method text default 'MANUAL',
  p_voice_transcript text default null,
  p_client_tx_id uuid default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_shift_id uuid;
  v_tx uuid; v_item jsonb; v_prod products%rowtype;
  v_rec record; v_mod product_modifiers%rowtype; v_ing ingredients%rowtype;
  v_mod_id_txt text;
  v_qty int;
  v_rev bigint := 0;
  v_cogs bigint := 0;
  v_ing_need numeric(12,2);
  v_line_ing_cost bigint;
  v_recipe_total_cost bigint;
  v_mod_total_cost bigint;
  v_mod_unit_price bigint;
  v_unit_price bigint;
  v_unit_cost bigint;
  v_item_note text;
  v_mod_snapshots jsonb;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if not exists (select 1 from branches b
                 where b.id = p_branch_id and b.org_id = v_org and b.is_active) then
    raise exception 'BRANCH_NOT_FOUND';
  end if;
  if v_role <> 'OWNER' and p_branch_id is distinct from auth_branch_id() then
    raise exception 'FORBIDDEN';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'EMPTY_CART';
  end if;
  -- idempotency: resend with same client_tx_id returns existing transaction
  if p_client_tx_id is not null then
    select id into v_tx from transactions
      where branch_id = p_branch_id and client_tx_id = p_client_tx_id;
    if found then return v_tx; end if;
  end if;

  -- Lock products & ingredients in deterministic UUID order to prevent deadlocks
  perform 1 from products p
    where p.branch_id = p_branch_id
      and p.id in (
        select (elem->>'product_id')::uuid
          from jsonb_array_elements(p_items) as elem
         where elem ? 'product_id'
      )
    order by p.id
    for update;

  perform 1 from ingredients ing
    where ing.branch_id = p_branch_id
      and (
        ing.id in (
          select pr.ingredient_id
            from product_recipes pr
           where pr.product_id in (
             select (elem->>'product_id')::uuid
               from jsonb_array_elements(p_items) as elem
              where elem ? 'product_id'
           )
        )
        or ing.id in (
          select pm.ingredient_id
            from product_modifiers pm
           where pm.ingredient_id is not null
             and pm.product_id in (
               select (elem->>'product_id')::uuid
                 from jsonb_array_elements(p_items) as elem
                where elem ? 'product_id'
             )
        )
      )
    order by ing.id
    for update;

  -- Attach active OPEN shift for this branch if one exists (v4 POS Shifts)
  select id into v_shift_id
    from pos_shifts
   where org_id = v_org
     and branch_id = p_branch_id
     and status = 'OPEN'
   limit 1;

  insert into transactions (org_id, branch_id, shift_id, created_by, payment_method, input_method,
                            voice_transcript, client_tx_id)
  values (v_org, p_branch_id, v_shift_id, auth.uid(), p_payment_method, p_input_method,
          p_voice_transcript, p_client_tx_id)
  returning id into v_tx;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_qty := (v_item->>'quantity')::int;
    if v_qty is null or v_qty <= 0 then raise exception 'INVALID_QTY'; end if;

    select * into v_prod from products
      where id = (v_item->>'product_id')::uuid and branch_id = p_branch_id and is_active
      for update;
    if not found then raise exception 'PRODUCT_NOT_FOUND'; end if;

    v_recipe_total_cost := 0;
    v_mod_total_cost := 0;
    v_mod_unit_price := 0;
    v_mod_snapshots := '[]'::jsonb;
    v_item_note := nullif(trim(coalesce(v_item->>'note', '')), '');

    -- 1. Stock handling by inventory_mode
    if v_prod.inventory_mode = 'DIRECT' then
      if v_prod.stock < v_qty then
        raise exception 'INSUFFICIENT_STOCK:%', v_prod.name;
      end if;

      update products set stock = stock - v_qty, updated_at = now() where id = v_prod.id;

      insert into stock_movements (org_id, branch_id, product_id, movement_type,
                                   quantity_change, stock_after, reference_type, reference_id, created_by)
      values (v_org, p_branch_id, v_prod.id, 'SALE', -v_qty, v_prod.stock - v_qty,
              'TRANSACTION', v_tx, auth.uid());

    elsif v_prod.inventory_mode = 'RECIPE' then
      if not exists (select 1 from product_recipes where product_id = v_prod.id) then
        raise exception 'VALIDATION_ERROR:Resep belum diatur untuk menu %', v_prod.name;
      end if;

      for v_rec in
        select pr.ingredient_id, pr.quantity_needed
          from product_recipes pr
         where pr.product_id = v_prod.id
         order by pr.ingredient_id
      loop
        select * into v_ing from ingredients
          where id = v_rec.ingredient_id and branch_id = p_branch_id and is_active
          for update;
        if not found then
          raise exception 'VALIDATION_ERROR:Bahan baku resep menu % tidak aktif atau tidak ditemukan', v_prod.name;
        end if;

        v_ing_need := round(v_rec.quantity_needed * v_qty, 2);
        if v_ing.current_stock < v_ing_need then
          raise exception 'INSUFFICIENT_STOCK:% (untuk %)', v_ing.name, v_prod.name;
        end if;

        v_line_ing_cost := greatest(0, round((v_ing_need * v_ing.cost_per_1000_units) / 1000.0)::bigint);

        update ingredients
           set current_stock = current_stock - v_ing_need, updated_at = now()
         where id = v_ing.id;

        insert into ingredient_movements (org_id, branch_id, ingredient_id, movement_type,
                                          quantity_change, stock_after, total_cost,
                                          reference_type, reference_id, note, created_by)
        values (v_org, p_branch_id, v_ing.id, 'SALE', -v_ing_need, v_ing.current_stock - v_ing_need,
                v_line_ing_cost, 'TRANSACTION', v_tx, v_prod.name || ' x' || v_qty, auth.uid());

        v_recipe_total_cost := v_recipe_total_cost + v_line_ing_cost;
      end loop;
    end if;

    -- 2. Optional Modifiers / Add-ons
    if v_item ? 'modifiers' and jsonb_typeof(v_item->'modifiers') = 'array' then
      for v_mod_id_txt in select * from jsonb_array_elements_text(v_item->'modifiers') loop
        select * into v_mod from product_modifiers
          where id = v_mod_id_txt::uuid and product_id = v_prod.id and is_active;
        if not found then
          raise exception 'VALIDATION_ERROR:Opsi tambahan (modifier) tidak ditemukan untuk %', v_prod.name;
        end if;

        v_mod_unit_price := v_mod_unit_price + v_mod.extra_price;
        v_line_ing_cost := 0;

        if v_mod.ingredient_id is not null and v_mod.quantity_needed > 0 then
          select * into v_ing from ingredients
            where id = v_mod.ingredient_id and branch_id = p_branch_id and is_active
            for update;
          if not found then
            raise exception 'VALIDATION_ERROR:Bahan modifier % tidak aktif', v_mod.name;
          end if;

          v_ing_need := round(v_mod.quantity_needed * v_qty, 2);
          if v_ing.current_stock < v_ing_need then
            raise exception 'INSUFFICIENT_STOCK:% (opsi %)', v_ing.name, v_mod.name;
          end if;

          v_line_ing_cost := greatest(0, round((v_ing_need * v_ing.cost_per_1000_units) / 1000.0)::bigint);

          update ingredients
             set current_stock = current_stock - v_ing_need, updated_at = now()
           where id = v_ing.id;

          insert into ingredient_movements (org_id, branch_id, ingredient_id, movement_type,
                                            quantity_change, stock_after, total_cost,
                                            reference_type, reference_id, note, created_by)
          values (v_org, p_branch_id, v_ing.id, 'SALE', -v_ing_need, v_ing.current_stock - v_ing_need,
                  v_line_ing_cost, 'TRANSACTION', v_tx,
                  v_prod.name || ' (+' || v_mod.name || ') x' || v_qty, auth.uid());

          v_mod_total_cost := v_mod_total_cost + v_line_ing_cost;
        end if;

        v_mod_snapshots := v_mod_snapshots || jsonb_build_array(
          jsonb_build_object(
            'id', v_mod.id,
            'name', v_mod.name,
            'extra_price', v_mod.extra_price
          )
        );
      end loop;
    end if;

    v_unit_price := v_prod.selling_price + v_mod_unit_price;

    if v_prod.inventory_mode = 'RECIPE' then
      v_unit_cost := greatest(0, round((v_recipe_total_cost + v_mod_total_cost)::numeric / v_qty)::bigint);
      v_cogs := v_cogs + v_recipe_total_cost + v_mod_total_cost;
    else
      v_unit_cost := v_prod.cost_price + greatest(0, round(v_mod_total_cost::numeric / v_qty)::bigint);
      v_cogs := v_cogs + (v_qty * v_prod.cost_price) + v_mod_total_cost;
    end if;

    insert into transaction_items (org_id, branch_id, transaction_id, product_id,
                                   product_name, quantity, unit_cost, unit_price,
                                   item_note, modifiers)
    values (v_org, p_branch_id, v_tx, v_prod.id, v_prod.name, v_qty,
            v_unit_cost, v_unit_price, v_item_note, v_mod_snapshots);

    v_rev := v_rev + (v_qty * v_unit_price);
  end loop;

  update transactions set total_revenue = v_rev, total_cogs = v_cogs where id = v_tx;
  return v_tx;
end $$;

revoke all on function create_sale(uuid, jsonb, text, text, text, uuid) from public;
grant execute on function create_sale(uuid, jsonb, text, text, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- void_sale — Owner only. Sets status to VOID.
-- p_return_stock = true  -> returns stock to products & ingredients (VOID_RETURN)
-- p_return_stock = false -> already cooked/spoiled, logs cost as WASTE instead
-- ---------------------------------------------------------------------------

create or replace function void_sale(
  p_tx_id uuid,
  p_reason text,
  p_return_stock boolean default true
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_tx transactions%rowtype;
  v_mov record;
  v_ing_mov record;
  v_prod products%rowtype;
  v_ing ingredients%rowtype;
  v_return_qty int;
  v_ing_return_qty numeric(12,2);
  v_waste_cost bigint;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if v_role <> 'OWNER' then raise exception 'FORBIDDEN'; end if;
  if p_reason is null or trim(p_reason) = '' then raise exception 'VALIDATION_ERROR:Alasan void wajib diisi'; end if;

  select * into v_tx from transactions
    where id = p_tx_id and org_id = v_org
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_tx.status = 'VOID' then raise exception 'CONFLICT:Transaksi sudah di-void'; end if;

  -- Mark as void
  update transactions
  set status = 'VOID',
      voided_at = now(),
      voided_by = auth.uid(),
      void_reason = trim(p_reason)
  where id = p_tx_id;

  -- 1. Handle DIRECT product stock movements recorded during this sale
  for v_mov in
    select sm.product_id, sm.quantity_change
      from stock_movements sm
     where sm.reference_type = 'TRANSACTION'
       and sm.reference_id = p_tx_id
       and sm.movement_type = 'SALE'
     order by sm.product_id
  loop
    v_return_qty := abs(v_mov.quantity_change);
    select * into v_prod from products where id = v_mov.product_id for update;
    if found and v_return_qty > 0 then
      if coalesce(p_return_stock, true) then
        update products
           set stock = stock + v_return_qty, updated_at = now()
         where id = v_prod.id;

        insert into stock_movements (org_id, branch_id, product_id, movement_type,
                                     quantity_change, stock_after, reference_type, reference_id,
                                     note, created_by)
        values (v_org, v_tx.branch_id, v_prod.id, 'VOID_RETURN',
                v_return_qty, v_prod.stock + v_return_qty,
                'TRANSACTION', p_tx_id, trim(p_reason), auth.uid());
      else
        v_waste_cost := v_return_qty * v_prod.cost_price;
        insert into stock_movements (org_id, branch_id, product_id, movement_type,
                                     quantity_change, stock_after, unit_cost, total_cost,
                                     reference_type, reference_id, note, created_by)
        values (v_org, v_tx.branch_id, v_prod.id, 'WASTE',
                0, v_prod.stock, v_prod.cost_price, v_waste_cost,
                'TRANSACTION', p_tx_id, 'Void (barang rusak/terpakai): ' || trim(p_reason), auth.uid());
      end if;
    end if;
  end loop;

  -- 2. Handle RECIPE / Modifier ingredient movements recorded during this sale
  for v_ing_mov in
    select im.ingredient_id, im.quantity_change, im.total_cost
      from ingredient_movements im
     where im.reference_type = 'TRANSACTION'
       and im.reference_id = p_tx_id
       and im.movement_type = 'SALE'
     order by im.ingredient_id
  loop
    v_ing_return_qty := abs(v_ing_mov.quantity_change);
    select * into v_ing from ingredients where id = v_ing_mov.ingredient_id for update;
    if found and v_ing_return_qty > 0 then
      if coalesce(p_return_stock, true) then
        update ingredients
           set current_stock = current_stock + v_ing_return_qty, updated_at = now()
         where id = v_ing.id;

        insert into ingredient_movements (org_id, branch_id, ingredient_id, movement_type,
                                          quantity_change, stock_after, total_cost,
                                          reference_type, reference_id, note, created_by)
        values (v_org, v_tx.branch_id, v_ing.id, 'VOID_RETURN',
                v_ing_return_qty, v_ing.current_stock + v_ing_return_qty, 0,
                'TRANSACTION', p_tx_id, trim(p_reason), auth.uid());
      else
        insert into ingredient_movements (org_id, branch_id, ingredient_id, movement_type,
                                          quantity_change, stock_after, total_cost,
                                          reference_type, reference_id, note, created_by)
        values (v_org, v_tx.branch_id, v_ing.id, 'WASTE',
                0, v_ing.current_stock, coalesce(v_ing_mov.total_cost, 0),
                'TRANSACTION', p_tx_id, 'Void setelah dimasak: ' || trim(p_reason), auth.uid());
      end if;
    end if;
  end loop;
end $$;

revoke all on function void_sale(uuid, text, boolean) from public;
grant execute on function void_sale(uuid, text, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- restock_product — Owner or Cashier (own branch). Adds stock.
-- ---------------------------------------------------------------------------

create or replace function restock_product(
  p_product_id uuid,
  p_qty int,
  p_unit_cost bigint default null,
  p_note text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_branch uuid := auth_branch_id();
  v_prod products%rowtype;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'VALIDATION_ERROR:Qty harus lebih dari 0'; end if;

  select * into v_prod from products
    where id = p_product_id and org_id = v_org and is_active
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  -- Cashier can only restock their own branch
  if v_role <> 'OWNER' and v_prod.branch_id is distinct from v_branch then
    raise exception 'FORBIDDEN';
  end if;

  if v_prod.inventory_mode <> 'DIRECT' then
    raise exception 'VALIDATION_ERROR:Produk resep atau jasa tidak memiliki stok fisik langsung. Silakan restock bahan bakunya.';
  end if;

  -- Optional Weighted Average Cost update when p_unit_cost is supplied
  if p_unit_cost is not null and p_unit_cost >= 0 then
    update products
    set stock = stock + p_qty,
        cost_price = greatest(
          0,
          round(((v_prod.stock::numeric * v_prod.cost_price) + (p_qty::numeric * p_unit_cost)) / (v_prod.stock + p_qty))::bigint
        ),
        updated_at = now()
    where id = p_product_id;
  else
    update products
    set stock = stock + p_qty, updated_at = now()
    where id = p_product_id;
  end if;

  insert into stock_movements (org_id, branch_id, product_id, movement_type,
                               quantity_change, stock_after, unit_cost, total_cost,
                               note, created_by)
  values (v_org, v_prod.branch_id, p_product_id, 'RESTOCK',
          p_qty, v_prod.stock + p_qty, p_unit_cost,
          coalesce(p_unit_cost, v_prod.cost_price) * p_qty,
          p_note, auth.uid());
end $$;

revoke all on function restock_product(uuid, int, bigint, text) from public;
grant execute on function restock_product(uuid, int, bigint, text) to authenticated;

-- ---------------------------------------------------------------------------
-- adjust_stock — Owner or Cashier (own branch). Sets stock to a new value.
-- ---------------------------------------------------------------------------

create or replace function adjust_stock(
  p_product_id uuid,
  p_new_stock int,
  p_reason text
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_branch uuid := auth_branch_id();
  v_prod products%rowtype;
  v_diff int;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if p_new_stock is null or p_new_stock < 0 then raise exception 'VALIDATION_ERROR:Stok baru harus >= 0'; end if;
  if p_reason is null or trim(p_reason) = '' then raise exception 'VALIDATION_ERROR:Alasan penyesuaian wajib diisi'; end if;

  select * into v_prod from products
    where id = p_product_id and org_id = v_org and is_active
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  if v_role <> 'OWNER' and v_prod.branch_id is distinct from v_branch then
    raise exception 'FORBIDDEN';
  end if;

  v_diff := p_new_stock - v_prod.stock;

  update products
  set stock = p_new_stock, updated_at = now()
  where id = p_product_id;

  insert into stock_movements (org_id, branch_id, product_id, movement_type,
                               quantity_change, stock_after,
                               note, created_by)
  values (v_org, v_prod.branch_id, p_product_id, 'ADJUSTMENT',
          v_diff, p_new_stock,
          trim(p_reason), auth.uid());
end $$;

revoke all on function adjust_stock(uuid, int, text) from public;
grant execute on function adjust_stock(uuid, int, text) to authenticated;

-- ---------------------------------------------------------------------------
-- transfer_stock — Owner only. Moves stock between branches (same SKU).
-- Locks both products in ID order to prevent deadlocks.
-- ---------------------------------------------------------------------------

create or replace function transfer_stock(
  p_from_product_id uuid,
  p_to_product_id uuid,
  p_qty int,
  p_recommendation_id uuid default null
) returns uuid  -- returns stock_transfers.id
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_from products%rowtype;
  v_to products%rowtype;
  v_transfer_id uuid;
  v_lock_first uuid;
  v_lock_second uuid;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if v_role <> 'OWNER' then raise exception 'FORBIDDEN'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'VALIDATION_ERROR:Qty harus lebih dari 0'; end if;
  if p_from_product_id = p_to_product_id then raise exception 'VALIDATION_ERROR:Produk asal dan tujuan tidak boleh sama'; end if;

  -- Lock in ID order to prevent deadlocks
  if p_from_product_id < p_to_product_id then
    v_lock_first := p_from_product_id;
    v_lock_second := p_to_product_id;
  else
    v_lock_first := p_to_product_id;
    v_lock_second := p_from_product_id;
  end if;

  perform 1 from products where id = v_lock_first for update;
  perform 1 from products where id = v_lock_second for update;

  select * into v_from from products
    where id = p_from_product_id and org_id = v_org and is_active;
  if not found then raise exception 'NOT_FOUND:Produk asal tidak ditemukan'; end if;

  select * into v_to from products
    where id = p_to_product_id and org_id = v_org and is_active;
  if not found then raise exception 'NOT_FOUND:Produk tujuan tidak ditemukan'; end if;

  -- Validate: same SKU (case-insensitive), different branches, same org
  if lower(v_from.sku) <> lower(v_to.sku) then
    raise exception 'VALIDATION_ERROR:SKU produk asal dan tujuan harus sama';
  end if;
  if v_from.branch_id = v_to.branch_id then
    raise exception 'VALIDATION_ERROR:Cabang asal dan tujuan harus berbeda';
  end if;
  if v_from.stock < p_qty then
    raise exception 'INSUFFICIENT_STOCK:%', v_from.name;
  end if;

  -- Deduct source
  update products set stock = stock - p_qty, updated_at = now() where id = p_from_product_id;
  -- Add to destination
  update products set stock = stock + p_qty, updated_at = now() where id = p_to_product_id;

  -- Create transfer record
  insert into stock_transfers (org_id, from_branch_id, to_branch_id,
                               from_product_id, to_product_id,
                               quantity, source_recommendation_id, created_by)
  values (v_org, v_from.branch_id, v_to.branch_id,
          p_from_product_id, p_to_product_id,
          p_qty, p_recommendation_id, auth.uid())
  returning id into v_transfer_id;

  -- Source movement (TRANSFER_OUT)
  insert into stock_movements (org_id, branch_id, product_id, movement_type,
                               quantity_change, stock_after,
                               reference_type, reference_id, created_by)
  values (v_org, v_from.branch_id, p_from_product_id, 'TRANSFER_OUT',
          -p_qty, v_from.stock - p_qty,
          'TRANSFER', v_transfer_id, auth.uid());

  -- Destination movement (TRANSFER_IN)
  insert into stock_movements (org_id, branch_id, product_id, movement_type,
                               quantity_change, stock_after,
                               reference_type, reference_id, created_by)
  values (v_org, v_to.branch_id, p_to_product_id, 'TRANSFER_IN',
          p_qty, v_to.stock + p_qty,
          'TRANSFER', v_transfer_id, auth.uid());

  -- Mark recommendation as resolved if provided
  if p_recommendation_id is not null then
    update ml_recommendations
    set is_resolved = true, resolved_at = now()
    where id = p_recommendation_id and org_id = v_org;
  end if;

  return v_transfer_id;
end $$;

revoke all on function transfer_stock(uuid, uuid, int, uuid) from public;
grant execute on function transfer_stock(uuid, uuid, int, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- import_sales_batch — Owner only. Creates historical transactions.
-- p_rows: [{"transaction_date":"2026-10-15T10:00:00+07:00","payment_method":"CASH",
--           "items":[{"product_id":"uuid","quantity":2,"unit_price":18000}]}]
-- Returns JSON with created count and total revenue.
-- ---------------------------------------------------------------------------

create or replace function import_sales_batch(
  p_branch_id uuid,
  p_rows jsonb,
  p_deduct_stock boolean default false
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_row jsonb;
  v_item jsonb;
  v_tx_id uuid;
  v_prod products%rowtype;
  v_qty int;
  v_unit_price bigint;
  v_rev bigint;
  v_cogs bigint;
  v_tx_date timestamptz;
  v_count int := 0;
  v_total_revenue bigint := 0;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if v_role <> 'OWNER' then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from branches b
                 where b.id = p_branch_id and b.org_id = v_org and b.is_active) then
    raise exception 'BRANCH_NOT_FOUND';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'VALIDATION_ERROR:Data kosong';
  end if;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_tx_date := (v_row->>'transaction_date')::timestamptz;
    v_rev := 0;
    v_cogs := 0;

    insert into transactions (org_id, branch_id, created_by, transaction_date,
                              payment_method, input_method)
    values (v_org, p_branch_id, auth.uid(), v_tx_date,
            coalesce(v_row->>'payment_method', 'CASH'), 'IMPORT')
    returning id into v_tx_id;

    for v_item in select * from jsonb_array_elements(v_row->'items') loop
      v_qty := (v_item->>'quantity')::int;
      if v_qty is null or v_qty <= 0 then continue; end if;

      select * into v_prod from products
        where id = (v_item->>'product_id')::uuid
          and branch_id = p_branch_id and is_active;
      if not found then continue; end if;

      -- Use provided unit_price or product's current selling_price
      v_unit_price := coalesce((v_item->>'unit_price')::bigint, v_prod.selling_price);

      insert into transaction_items (org_id, branch_id, transaction_id, product_id,
                                     product_name, quantity, unit_cost, unit_price)
      values (v_org, p_branch_id, v_tx_id, v_prod.id, v_prod.name,
              v_qty, v_prod.cost_price, v_unit_price);

      v_rev  := v_rev  + v_qty * v_unit_price;
      v_cogs := v_cogs + v_qty * v_prod.cost_price;

      if p_deduct_stock then
        if v_prod.stock >= v_qty then
          update products set stock = stock - v_qty, updated_at = now() where id = v_prod.id;

          insert into stock_movements (org_id, branch_id, product_id, movement_type,
                                       quantity_change, stock_after,
                                       reference_type, reference_id, created_by)
          values (v_org, p_branch_id, v_prod.id, 'SALE', -v_qty, v_prod.stock - v_qty,
                  'TRANSACTION', v_tx_id, auth.uid());
        end if;
        -- If insufficient stock and deduct requested, skip deduction silently
        -- (error reporting happens at the TypeScript layer per row)
      end if;
    end loop;

    update transactions set total_revenue = v_rev, total_cogs = v_cogs where id = v_tx_id;
    v_count := v_count + 1;
    v_total_revenue := v_total_revenue + v_rev;
  end loop;

  return jsonb_build_object('created', v_count, 'total_revenue', v_total_revenue);
end $$;

revoke all on function import_sales_batch(uuid, jsonb, boolean) from public;
grant execute on function import_sales_batch(uuid, jsonb, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- import_products_batch — Owner only. Upserts products by (branch_id, sku).
-- p_rows: [{"sku":"KP-001","name":"Es Kopi Susu","category":"Minuman",
--           "cost_price":7000,"selling_price":18000,"stock":100,
--           "min_stock_alert":10,"aliases":["kopsu","kopi susu"]}]
-- Returns JSON with upsert stats.
-- ---------------------------------------------------------------------------

create or replace function import_products_batch(
  p_branch_id uuid,
  p_rows jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_row jsonb;
  v_existing products%rowtype;
  v_product_id uuid;
  v_sku text;
  v_stock int;
  v_inserted int := 0;
  v_updated int := 0;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if v_role <> 'OWNER' then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from branches b
                 where b.id = p_branch_id and b.org_id = v_org and b.is_active) then
    raise exception 'BRANCH_NOT_FOUND';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'VALIDATION_ERROR:Data kosong';
  end if;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_sku := trim(v_row->>'sku');
    if v_sku is null or v_sku = '' then continue; end if;

    select * into v_existing from products
      where branch_id = p_branch_id and sku = v_sku
      for update;

    if found then
      -- Update existing product (do NOT change stock — D6)
      update products set
        name = coalesce(trim(v_row->>'name'), v_existing.name),
        category = coalesce(trim(v_row->>'category'), v_existing.category),
        cost_price = coalesce((v_row->>'cost_price')::bigint, v_existing.cost_price),
        selling_price = coalesce((v_row->>'selling_price')::bigint, v_existing.selling_price),
        min_stock_alert = coalesce((v_row->>'min_stock_alert')::int, v_existing.min_stock_alert),
        aliases = case
          when v_row ? 'aliases' and jsonb_typeof(v_row->'aliases') = 'array'
          then (select array_agg(a::text) from jsonb_array_elements_text(v_row->'aliases') as a)
          else v_existing.aliases
        end,
        is_active = true,
        updated_at = now()
      where id = v_existing.id;
      v_updated := v_updated + 1;
    else
      -- Insert new product with stock from import data
      v_stock := coalesce((v_row->>'stock')::int, 0);
      if v_stock < 0 then v_stock := 0; end if;

      insert into products (org_id, branch_id, sku, name, category,
                            cost_price, selling_price, stock, min_stock_alert, aliases)
      values (v_org, p_branch_id, v_sku,
              trim(v_row->>'name'),
              trim(v_row->>'category'),
              coalesce((v_row->>'cost_price')::bigint, 0),
              coalesce((v_row->>'selling_price')::bigint, 0),
              v_stock,
              coalesce((v_row->>'min_stock_alert')::int, 10),
              case
                when v_row ? 'aliases' and jsonb_typeof(v_row->'aliases') = 'array'
                then (select array_agg(a::text) from jsonb_array_elements_text(v_row->'aliases') as a)
                else '{}'::text[]
              end)
      returning id into v_product_id;

      -- Create IMPORT stock movement if stock > 0
      if v_stock > 0 then
        insert into stock_movements (org_id, branch_id, product_id, movement_type,
                                     quantity_change, stock_after, note, created_by)
        values (v_org, p_branch_id, v_product_id, 'IMPORT',
                v_stock, v_stock, 'Import produk', auth.uid());
      end if;

      v_inserted := v_inserted + 1;
    end if;
  end loop;

  return jsonb_build_object('inserted', v_inserted, 'updated', v_updated);
end $$;

revoke all on function import_products_batch(uuid, jsonb) from public;
grant execute on function import_products_batch(uuid, jsonb) to authenticated;

-- ===========================================================================
-- Hybrid POS v2 RPCs: Product Waste, Recipes/Modifiers, & Ingredients
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- record_product_waste — Owner or Cashier (own branch). Deducts damaged DIRECT stock.
-- ---------------------------------------------------------------------------

create or replace function record_product_waste(
  p_product_id uuid,
  p_qty int,
  p_reason text
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_branch uuid := auth_branch_id();
  v_prod products%rowtype;
  v_waste_cost bigint;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'VALIDATION_ERROR:Qty waste harus lebih dari 0'; end if;
  if p_reason is null or trim(p_reason) = '' then raise exception 'VALIDATION_ERROR:Alasan barang rusak wajib diisi'; end if;

  select * into v_prod from products
    where id = p_product_id and org_id = v_org and is_active
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  if v_role <> 'OWNER' and v_prod.branch_id is distinct from v_branch then
    raise exception 'FORBIDDEN';
  end if;
  if v_prod.inventory_mode <> 'DIRECT' then
    raise exception 'VALIDATION_ERROR:Gunakan pencatatan waste bahan baku untuk menu resep';
  end if;
  if v_prod.stock < p_qty then
    raise exception 'INSUFFICIENT_STOCK:%', v_prod.name;
  end if;

  v_waste_cost := p_qty::bigint * v_prod.cost_price;

  update products
     set stock = stock - p_qty, updated_at = now()
   where id = p_product_id;

  insert into stock_movements (org_id, branch_id, product_id, movement_type,
                               quantity_change, stock_after, unit_cost, total_cost,
                               note, created_by)
  values (v_org, v_prod.branch_id, p_product_id, 'WASTE',
          -p_qty, v_prod.stock - p_qty, v_prod.cost_price, v_waste_cost,
          trim(p_reason), auth.uid());
end $$;

revoke all on function record_product_waste(uuid, int, text) from public;
grant execute on function record_product_waste(uuid, int, text) to authenticated;

-- ---------------------------------------------------------------------------
-- save_product_recipe — Owner only. Configures inventory_mode, BOM lines & modifiers.
-- ---------------------------------------------------------------------------

create or replace function save_product_recipe(
  p_product_id uuid,
  p_inventory_mode text,
  p_recipe_items jsonb default '[]'::jsonb,
  p_modifiers jsonb default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_prod products%rowtype;
  v_item jsonb;
  v_mod jsonb;
  v_ing ingredients%rowtype;
  v_qty numeric(12,2);
  v_new_cost bigint;
  v_mod_id uuid;
  v_kept_mod_ids uuid[] := '{}';
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if v_role <> 'OWNER' then raise exception 'FORBIDDEN'; end if;
  if p_inventory_mode not in ('DIRECT', 'RECIPE', 'NONE') then
    raise exception 'VALIDATION_ERROR:Mode inventaris tidak valid';
  end if;

  select * into v_prod from products
    where id = p_product_id and org_id = v_org
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  if p_inventory_mode = 'RECIPE' and (
    p_recipe_items is null
    or jsonb_typeof(p_recipe_items) <> 'array'
    or jsonb_array_length(p_recipe_items) = 0
  ) then
    raise exception 'VALIDATION_ERROR:Menu mode RECIPE wajib memiliki minimal 1 bahan baku';
  end if;

  update products
     set inventory_mode = p_inventory_mode,
         updated_at = now()
   where id = p_product_id;

  -- Replace recipe items cleanly
  delete from product_recipes where product_id = p_product_id;

  if p_inventory_mode = 'RECIPE' and p_recipe_items is not null then
    for v_item in select * from jsonb_array_elements(p_recipe_items) loop
      v_qty := round((v_item->>'quantity_needed')::numeric, 2);
      if v_qty is null or v_qty <= 0 then
        raise exception 'VALIDATION_ERROR:Takaran bahan harus lebih dari 0';
      end if;

      select * into v_ing from ingredients
        where id = (v_item->>'ingredient_id')::uuid
          and branch_id = v_prod.branch_id
          and org_id = v_org
          and is_active;
      if not found then
        raise exception 'VALIDATION_ERROR:Bahan baku tidak ditemukan pada cabang produk ini';
      end if;

      insert into product_recipes (org_id, branch_id, product_id, ingredient_id, quantity_needed)
      values (v_org, v_prod.branch_id, p_product_id, v_ing.id, v_qty);
    end loop;
  end if;

  -- Optionally sync modifiers
  if p_modifiers is not null and jsonb_typeof(p_modifiers) = 'array' then
    for v_mod in select * from jsonb_array_elements(p_modifiers) loop
      if v_mod ? 'id' and nullif(trim(v_mod->>'id'), '') is not null then
        v_mod_id := (v_mod->>'id')::uuid;
        update product_modifiers
           set name = trim(v_mod->>'name'),
               extra_price = greatest(0, coalesce((v_mod->>'extra_price')::bigint, 0)),
               ingredient_id = case
                 when nullif(trim(coalesce(v_mod->>'ingredient_id', '')), '') is not null
                 then (v_mod->>'ingredient_id')::uuid
                 else null
               end,
               quantity_needed = greatest(0, coalesce(round((v_mod->>'quantity_needed')::numeric, 2), 0)),
               is_active = true
         where id = v_mod_id and product_id = p_product_id and org_id = v_org;
        v_kept_mod_ids := array_append(v_kept_mod_ids, v_mod_id);
      else
        insert into product_modifiers (org_id, branch_id, product_id, name, extra_price, ingredient_id, quantity_needed)
        values (
          v_org,
          v_prod.branch_id,
          p_product_id,
          trim(v_mod->>'name'),
          greatest(0, coalesce((v_mod->>'extra_price')::bigint, 0)),
          case
            when nullif(trim(coalesce(v_mod->>'ingredient_id', '')), '') is not null
            then (v_mod->>'ingredient_id')::uuid
            else null
          end,
          greatest(0, coalesce(round((v_mod->>'quantity_needed')::numeric, 2), 0))
        )
        returning id into v_mod_id;
        v_kept_mod_ids := array_append(v_kept_mod_ids, v_mod_id);
      end if;
    end loop;

    update product_modifiers
       set is_active = false
     where product_id = p_product_id
       and org_id = v_org
       and not (id = any(v_kept_mod_ids));
  end if;

  v_new_cost := v_prod.cost_price;
  if p_inventory_mode = 'RECIPE' then
    v_new_cost := _recalc_product_recipe_cost(p_product_id);
  end if;

  return jsonb_build_object(
    'product_id', p_product_id,
    'inventory_mode', p_inventory_mode,
    'calculated_cost_price', v_new_cost
  );
end $$;

revoke all on function save_product_recipe(uuid, text, jsonb, jsonb) from public;
grant execute on function save_product_recipe(uuid, text, jsonb, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- restock_ingredient — Owner or Cashier (own branch).
-- Supports purchase unit conversion & Weighted Average Cost (WAC) auto-recalc!
-- ---------------------------------------------------------------------------

create or replace function restock_ingredient(
  p_ingredient_id uuid,
  p_qty numeric,
  p_total_cost bigint default null,
  p_use_purchase_unit boolean default false,
  p_note text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_branch uuid := auth_branch_id();
  v_ing ingredients%rowtype;
  v_added_qty numeric(12,2);
  v_new_stock numeric(12,2);
  v_old_value numeric;
  v_new_cost_1000 bigint;
  v_recorded_cost bigint;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'VALIDATION_ERROR:Jumlah restock bahan harus > 0'; end if;

  select * into v_ing from ingredients
    where id = p_ingredient_id and org_id = v_org and is_active
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  if v_role <> 'OWNER' and v_ing.branch_id is distinct from v_branch then
    raise exception 'FORBIDDEN';
  end if;

  if coalesce(p_use_purchase_unit, false) then
    v_added_qty := round(p_qty * v_ing.conversion_factor, 2);
  else
    v_added_qty := round(p_qty, 2);
  end if;

  if v_added_qty <= 0 then
    raise exception 'VALIDATION_ERROR:Kuantitas hasil konversi tidak valid';
  end if;

  v_new_stock := v_ing.current_stock + v_added_qty;
  v_new_cost_1000 := v_ing.cost_per_1000_units;

  if p_total_cost is not null and p_total_cost >= 0 then
    v_old_value := (v_ing.current_stock * v_ing.cost_per_1000_units) / 1000.0;
    v_new_cost_1000 := greatest(
      0,
      round(((v_old_value + p_total_cost) * 1000.0) / v_new_stock)::bigint
    );
    v_recorded_cost := p_total_cost;
  else
    v_recorded_cost := greatest(0, round((v_added_qty * v_ing.cost_per_1000_units) / 1000.0)::bigint);
  end if;

  update ingredients
     set current_stock = v_new_stock,
         cost_per_1000_units = v_new_cost_1000,
         updated_at = now()
   where id = p_ingredient_id;

  insert into ingredient_movements (org_id, branch_id, ingredient_id, movement_type,
                                    quantity_change, stock_after, total_cost,
                                    note, created_by)
  values (v_org, v_ing.branch_id, p_ingredient_id, 'RESTOCK',
          v_added_qty, v_new_stock, v_recorded_cost,
          p_note, auth.uid());

  -- Recalculate cost_price of all RECIPE products using this ingredient
  perform _recalc_recipes_using_ingredient(p_ingredient_id);
end $$;

revoke all on function restock_ingredient(uuid, numeric, bigint, boolean, text) from public;
grant execute on function restock_ingredient(uuid, numeric, bigint, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------
-- adjust_ingredient — Physical opname for raw ingredients
-- ---------------------------------------------------------------------------

create or replace function adjust_ingredient(
  p_ingredient_id uuid,
  p_new_stock numeric,
  p_reason text
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_branch uuid := auth_branch_id();
  v_ing ingredients%rowtype;
  v_target numeric(12,2);
  v_diff numeric(12,2);
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if p_new_stock is null or p_new_stock < 0 then raise exception 'VALIDATION_ERROR:Stok baru harus >= 0'; end if;
  if p_reason is null or trim(p_reason) = '' then raise exception 'VALIDATION_ERROR:Alasan opname wajib diisi'; end if;

  select * into v_ing from ingredients
    where id = p_ingredient_id and org_id = v_org and is_active
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  if v_role <> 'OWNER' and v_ing.branch_id is distinct from v_branch then
    raise exception 'FORBIDDEN';
  end if;

  v_target := round(p_new_stock, 2);
  v_diff := v_target - v_ing.current_stock;

  update ingredients
     set current_stock = v_target, updated_at = now()
   where id = p_ingredient_id;

  insert into ingredient_movements (org_id, branch_id, ingredient_id, movement_type,
                                    quantity_change, stock_after, total_cost,
                                    note, created_by)
  values (v_org, v_ing.branch_id, p_ingredient_id, 'ADJUSTMENT',
          v_diff, v_target, 0,
          trim(p_reason), auth.uid());
end $$;

revoke all on function adjust_ingredient(uuid, numeric, text) from public;
grant execute on function adjust_ingredient(uuid, numeric, text) to authenticated;

-- ---------------------------------------------------------------------------
-- record_ingredient_waste — Deducts spoiled/wasted ingredient & logs Rupiah loss
-- ---------------------------------------------------------------------------

create or replace function record_ingredient_waste(
  p_ingredient_id uuid,
  p_qty numeric,
  p_reason text
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_branch uuid := auth_branch_id();
  v_ing ingredients%rowtype;
  v_waste_qty numeric(12,2);
  v_waste_cost bigint;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'VALIDATION_ERROR:Jumlah bahan rusak harus > 0'; end if;
  if p_reason is null or trim(p_reason) = '' then raise exception 'VALIDATION_ERROR:Alasan waste wajib diisi'; end if;

  select * into v_ing from ingredients
    where id = p_ingredient_id and org_id = v_org and is_active
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;

  if v_role <> 'OWNER' and v_ing.branch_id is distinct from v_branch then
    raise exception 'FORBIDDEN';
  end if;

  v_waste_qty := round(p_qty, 2);
  if v_ing.current_stock < v_waste_qty then
    raise exception 'INSUFFICIENT_STOCK:%', v_ing.name;
  end if;

  v_waste_cost := greatest(0, round((v_waste_qty * v_ing.cost_per_1000_units) / 1000.0)::bigint);

  update ingredients
     set current_stock = current_stock - v_waste_qty, updated_at = now()
   where id = p_ingredient_id;

  insert into ingredient_movements (org_id, branch_id, ingredient_id, movement_type,
                                    quantity_change, stock_after, total_cost,
                                    note, created_by)
  values (v_org, v_ing.branch_id, p_ingredient_id, 'WASTE',
          -v_waste_qty, v_ing.current_stock - v_waste_qty, v_waste_cost,
          trim(p_reason), auth.uid());
end $$;

revoke all on function record_ingredient_waste(uuid, numeric, text) from public;
grant execute on function record_ingredient_waste(uuid, numeric, text) to authenticated;

-- ---------------------------------------------------------------------------
-- transfer_ingredient — Owner only. Moves raw ingredients across branches (same SKU).
-- ---------------------------------------------------------------------------

create or replace function transfer_ingredient(
  p_from_ingredient_id uuid,
  p_to_ingredient_id uuid,
  p_qty numeric,
  p_recommendation_id uuid default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_from ingredients%rowtype;
  v_to ingredients%rowtype;
  v_lock_first uuid;
  v_lock_second uuid;
  v_qty_clean numeric(12,2);
  v_transfer_cost bigint;
  v_dest_old_val numeric;
  v_dest_new_stock numeric(12,2);
  v_dest_new_cost_1000 bigint;
  v_transfer_id uuid;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if v_role <> 'OWNER' then raise exception 'FORBIDDEN'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'VALIDATION_ERROR:Qty transfer harus > 0'; end if;
  if p_from_ingredient_id = p_to_ingredient_id then
    raise exception 'VALIDATION_ERROR:Bahan asal dan tujuan tidak boleh sama';
  end if;

  if p_from_ingredient_id < p_to_ingredient_id then
    v_lock_first := p_from_ingredient_id;
    v_lock_second := p_to_ingredient_id;
  else
    v_lock_first := p_to_ingredient_id;
    v_lock_second := p_from_ingredient_id;
  end if;

  perform 1 from ingredients where id = v_lock_first for update;
  perform 1 from ingredients where id = v_lock_second for update;

  select * into v_from from ingredients
    where id = p_from_ingredient_id and org_id = v_org and is_active;
  if not found then raise exception 'NOT_FOUND:Bahan asal tidak ditemukan'; end if;

  select * into v_to from ingredients
    where id = p_to_ingredient_id and org_id = v_org and is_active;
  if not found then raise exception 'NOT_FOUND:Bahan tujuan tidak ditemukan'; end if;

  if lower(v_from.sku) <> lower(v_to.sku) then
    raise exception 'VALIDATION_ERROR:SKU bahan asal dan tujuan harus sama';
  end if;
  if v_from.base_unit <> v_to.base_unit then
    raise exception 'VALIDATION_ERROR:Satuan dasar bahan asal dan tujuan harus sama';
  end if;
  if v_from.branch_id = v_to.branch_id then
    raise exception 'VALIDATION_ERROR:Cabang asal dan tujuan harus berbeda';
  end if;

  v_qty_clean := round(p_qty, 2);
  if v_from.current_stock < v_qty_clean then
    raise exception 'INSUFFICIENT_STOCK:%', v_from.name;
  end if;

  v_transfer_cost := greatest(0, round((v_qty_clean * v_from.cost_per_1000_units) / 1000.0)::bigint);
  v_dest_new_stock := v_to.current_stock + v_qty_clean;
  v_dest_old_val := (v_to.current_stock * v_to.cost_per_1000_units) / 1000.0;
  v_dest_new_cost_1000 := greatest(
    0,
    round(((v_dest_old_val + v_transfer_cost) * 1000.0) / v_dest_new_stock)::bigint
  );

  update ingredients
     set current_stock = current_stock - v_qty_clean, updated_at = now()
   where id = p_from_ingredient_id;

  update ingredients
     set current_stock = v_dest_new_stock,
         cost_per_1000_units = v_dest_new_cost_1000,
         updated_at = now()
   where id = p_to_ingredient_id;

  insert into ingredient_transfers (org_id, from_branch_id, to_branch_id,
                                    from_ingredient_id, to_ingredient_id,
                                    quantity, source_recommendation_id, created_by)
  values (v_org, v_from.branch_id, v_to.branch_id,
          p_from_ingredient_id, p_to_ingredient_id,
          v_qty_clean, p_recommendation_id, auth.uid())
  returning id into v_transfer_id;

  insert into ingredient_movements (org_id, branch_id, ingredient_id, movement_type,
                                    quantity_change, stock_after, total_cost,
                                    reference_type, reference_id, created_by)
  values (v_org, v_from.branch_id, p_from_ingredient_id, 'TRANSFER_OUT',
          -v_qty_clean, v_from.current_stock - v_qty_clean, v_transfer_cost,
          'TRANSFER', v_transfer_id, auth.uid());

  insert into ingredient_movements (org_id, branch_id, ingredient_id, movement_type,
                                    quantity_change, stock_after, total_cost,
                                    reference_type, reference_id, created_by)
  values (v_org, v_to.branch_id, p_to_ingredient_id, 'TRANSFER_IN',
          v_qty_clean, v_dest_new_stock, v_transfer_cost,
          'TRANSFER', v_transfer_id, auth.uid());

  perform _recalc_recipes_using_ingredient(p_to_ingredient_id);

  if p_recommendation_id is not null then
    update ml_recommendations
       set is_resolved = true, resolved_at = now()
     where id = p_recommendation_id and org_id = v_org;
  end if;

  return v_transfer_id;
end $$;

revoke all on function transfer_ingredient(uuid, uuid, numeric, uuid) from public;
grant execute on function transfer_ingredient(uuid, uuid, numeric, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- import_ingredients_batch — Owner only. Upserts raw ingredients by (branch_id, sku).
-- ---------------------------------------------------------------------------

create or replace function import_ingredients_batch(
  p_branch_id uuid,
  p_rows jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_row jsonb;
  v_existing ingredients%rowtype;
  v_ing_id uuid;
  v_sku text;
  v_unit text;
  v_stock numeric(12,2);
  v_cost_1000 bigint;
  v_inserted int := 0;
  v_updated int := 0;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if v_role <> 'OWNER' then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from branches b
                 where b.id = p_branch_id and b.org_id = v_org and b.is_active) then
    raise exception 'BRANCH_NOT_FOUND';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'VALIDATION_ERROR:Data bahan baku kosong';
  end if;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_sku := trim(v_row->>'sku');
    if v_sku is null or v_sku = '' then continue; end if;

    v_unit := coalesce(lower(trim(v_row->>'base_unit')), 'g');
    if v_unit not in ('g', 'ml', 'pcs') then v_unit := 'g'; end if;

    v_cost_1000 := greatest(0, coalesce((v_row->>'cost_per_1000_units')::bigint, 0));

    select * into v_existing from ingredients
      where branch_id = p_branch_id and sku = v_sku
      for update;

    if found then
      update ingredients set
        name = coalesce(nullif(trim(v_row->>'name'), ''), v_existing.name),
        category = coalesce(nullif(trim(v_row->>'category'), ''), v_existing.category),
        base_unit = v_unit,
        purchase_unit = coalesce(nullif(trim(v_row->>'purchase_unit'), ''), v_existing.purchase_unit),
        conversion_factor = greatest(0.01, coalesce((v_row->>'conversion_factor')::numeric, v_existing.conversion_factor)),
        cost_per_1000_units = v_cost_1000,
        min_stock_alert = greatest(0, coalesce((v_row->>'min_stock_alert')::numeric, v_existing.min_stock_alert)),
        is_active = true,
        updated_at = now()
      where id = v_existing.id;

      perform _recalc_recipes_using_ingredient(v_existing.id);
      v_updated := v_updated + 1;
    else
      v_stock := greatest(0, round(coalesce((v_row->>'current_stock')::numeric, 0), 2));

      insert into ingredients (org_id, branch_id, sku, name, category, base_unit,
                               purchase_unit, conversion_factor, current_stock,
                               min_stock_alert, cost_per_1000_units)
      values (
        v_org,
        p_branch_id,
        v_sku,
        trim(v_row->>'name'),
        coalesce(nullif(trim(v_row->>'category'), ''), 'Bahan Utama'),
        v_unit,
        nullif(trim(coalesce(v_row->>'purchase_unit', '')), ''),
        greatest(0.01, coalesce((v_row->>'conversion_factor')::numeric, 1)),
        v_stock,
        greatest(0, coalesce((v_row->>'min_stock_alert')::numeric, 0)),
        v_cost_1000
      )
      returning id into v_ing_id;

      if v_stock > 0 then
        insert into ingredient_movements (org_id, branch_id, ingredient_id, movement_type,
                                          quantity_change, stock_after, total_cost, note, created_by)
        values (
          v_org,
          p_branch_id,
          v_ing_id,
          'IMPORT',
          v_stock,
          v_stock,
          greatest(0, round((v_stock * v_cost_1000) / 1000.0)::bigint),
          'Import bahan baku',
          auth.uid()
        );
      end if;

      v_inserted := v_inserted + 1;
    end if;
  end loop;

  return jsonb_build_object('inserted', v_inserted, 'updated', v_updated);
end $$;

revoke all on function import_ingredients_batch(uuid, jsonb) from public;
grant execute on function import_ingredients_batch(uuid, jsonb) to authenticated;

-- ===========================================================================
-- Vendor Auto-Restock & WhatsApp Purchase Orders RPCs (v3)
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- approve_purchase_order — Owner only. Creates ORDERED PO + items atomically.
-- ---------------------------------------------------------------------------

create or replace function approve_purchase_order(
  p_branch_id uuid,
  p_vendor_id uuid,
  p_po_number text,
  p_items jsonb,
  p_wa_delivery_mode text default 'CLICK_TO_CHAT',
  p_wa_message text default null,
  p_notes text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_po_id uuid;
  v_item jsonb;
  v_type text;
  v_prod products%rowtype;
  v_ing ingredients%rowtype;
  v_order_qty numeric(12,2);
  v_conv numeric(12,2);
  v_base_qty numeric(12,2);
  v_unit_cost bigint;
  v_est_total bigint := 0;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if v_role <> 'OWNER' then raise exception 'FORBIDDEN'; end if;

  if not exists (select 1 from branches where id = p_branch_id and org_id = v_org and is_active) then
    raise exception 'BRANCH_NOT_FOUND';
  end if;
  if not exists (select 1 from vendors where id = p_vendor_id and org_id = v_org and is_active) then
    raise exception 'NOT_FOUND:Vendor tidak ditemukan';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'VALIDATION_ERROR:Daftar barang pesanan kosong';
  end if;

  insert into purchase_orders (
    org_id, branch_id, vendor_id, po_number, status,
    wa_delivery_mode, wa_sent_at, wa_message, notes, approved_by
  )
  values (
    v_org, p_branch_id, p_vendor_id, trim(p_po_number), 'ORDERED',
    coalesce(p_wa_delivery_mode, 'CLICK_TO_CHAT'), now(), p_wa_message, p_notes, auth.uid()
  )
  returning id into v_po_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_type := upper(trim(v_item->>'item_type'));
    v_order_qty := round(coalesce((v_item->>'order_qty')::numeric, 0), 2);
    if v_order_qty <= 0 then
      raise exception 'VALIDATION_ERROR:Kuantitas pesanan harus > 0';
    end if;

    v_unit_cost := greatest(0, coalesce((v_item->>'estimated_unit_cost')::bigint, 0));

    if v_type = 'PRODUCT' then
      select * into v_prod from products
        where id = (v_item->>'product_id')::uuid and branch_id = p_branch_id and org_id = v_org;
      if not found then
        raise exception 'NOT_FOUND:Produk pesanan tidak ditemukan pada cabang ini';
      end if;

      -- Auto-link default vendor if product had none yet
      if v_prod.vendor_id is null then
        update products set vendor_id = p_vendor_id where id = v_prod.id;
      end if;

      insert into purchase_order_items (
        org_id, po_id, item_type, product_id, item_name,
        order_qty, order_unit, conversion_factor, base_qty_equivalent, estimated_unit_cost
      )
      values (
        v_org, v_po_id, 'PRODUCT', v_prod.id, v_prod.name,
        round(v_order_qty, 0), coalesce(nullif(trim(v_item->>'order_unit'), ''), 'pcs'),
        1, round(v_order_qty, 0), v_unit_cost
      );

      v_est_total := v_est_total + round(v_order_qty * v_unit_cost)::bigint;

    elsif v_type = 'INGREDIENT' then
      select * into v_ing from ingredients
        where id = (v_item->>'ingredient_id')::uuid and branch_id = p_branch_id and org_id = v_org;
      if not found then
        raise exception 'NOT_FOUND:Bahan baku pesanan tidak ditemukan pada cabang ini';
      end if;

      if v_ing.vendor_id is null then
        update ingredients set vendor_id = p_vendor_id where id = v_ing.id;
      end if;

      v_conv := greatest(0.01, coalesce((v_item->>'conversion_factor')::numeric, v_ing.conversion_factor, 1));
      v_base_qty := round(v_order_qty * v_conv, 2);

      insert into purchase_order_items (
        org_id, po_id, item_type, ingredient_id, item_name,
        order_qty, order_unit, conversion_factor, base_qty_equivalent, estimated_unit_cost
      )
      values (
        v_org, v_po_id, 'INGREDIENT', v_ing.id, v_ing.name,
        v_order_qty,
        coalesce(nullif(trim(v_item->>'order_unit'), ''), v_ing.purchase_unit, v_ing.base_unit),
        v_conv,
        v_base_qty,
        v_unit_cost
      );

      v_est_total := v_est_total + round(v_order_qty * v_unit_cost)::bigint;
    else
      raise exception 'VALIDATION_ERROR:Tipe item PO tidak dikenal';
    end if;
  end loop;

  update purchase_orders set estimated_total = v_est_total where id = v_po_id;
  return v_po_id;
end $$;

revoke all on function approve_purchase_order(uuid, uuid, text, jsonb, text, text, text) from public;
grant execute on function approve_purchase_order(uuid, uuid, text, jsonb, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- receive_purchase_order — Owner or Cashier (own branch).
-- Atomically marks PO RECEIVED and adds stock to products & ingredients!
-- ---------------------------------------------------------------------------

create or replace function receive_purchase_order(
  p_po_id uuid,
  p_note text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_branch uuid := auth_branch_id();
  v_po purchase_orders%rowtype;
  v_line record;
  v_prod products%rowtype;
  v_ing ingredients%rowtype;
  v_add_int int;
  v_add_num numeric(12,2);
  v_line_total_cost bigint;
  v_old_val numeric;
  v_new_stock numeric(12,2);
  v_new_cost_1000 bigint;
  v_note text;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;

  select * into v_po from purchase_orders
    where id = p_po_id and org_id = v_org
    for update;
  if not found then raise exception 'NOT_FOUND:Purchase Order tidak ditemukan'; end if;

  if v_role <> 'OWNER' and v_po.branch_id is distinct from v_branch then
    raise exception 'FORBIDDEN';
  end if;

  if v_po.status <> 'ORDERED' then
    raise exception 'CONFLICT:Pesanan ini sudah diterima atau dibatalkan';
  end if;

  v_note := coalesce(nullif(trim(p_note), ''), 'Penerimaan PO ' || v_po.po_number);

  for v_line in
    select * from purchase_order_items where po_id = p_po_id order by id
  loop
    v_line_total_cost := greatest(0, round(v_line.order_qty * v_line.estimated_unit_cost)::bigint);

    if v_line.item_type = 'PRODUCT' and v_line.product_id is not null then
      v_add_int := greatest(1, round(v_line.base_qty_equivalent)::int);
      select * into v_prod from products where id = v_line.product_id for update;
      if found then
        update products
           set stock = stock + v_add_int,
               cost_price = case
                 when v_line.estimated_unit_cost > 0 then greatest(
                   0,
                   round(((v_prod.stock::numeric * v_prod.cost_price) + v_line_total_cost) / (v_prod.stock + v_add_int))::bigint
                 )
                 else cost_price
               end,
               updated_at = now()
         where id = v_prod.id;

        insert into stock_movements (org_id, branch_id, product_id, movement_type,
                                     quantity_change, stock_after, unit_cost, total_cost,
                                     note, created_by)
        values (v_org, v_po.branch_id, v_prod.id, 'RESTOCK',
                v_add_int, v_prod.stock + v_add_int,
                case when v_line.estimated_unit_cost > 0 then v_line.estimated_unit_cost else v_prod.cost_price end,
                v_line_total_cost, v_note, auth.uid());
      end if;

    elsif v_line.item_type = 'INGREDIENT' and v_line.ingredient_id is not null then
      v_add_num := greatest(0.01, round(v_line.base_qty_equivalent, 2));
      select * into v_ing from ingredients where id = v_line.ingredient_id for update;
      if found then
        v_new_stock := v_ing.current_stock + v_add_num;
        v_new_cost_1000 := v_ing.cost_per_1000_units;
        if v_line_total_cost > 0 then
          v_old_val := (v_ing.current_stock * v_ing.cost_per_1000_units) / 1000.0;
          v_new_cost_1000 := greatest(
            0,
            round(((v_old_val + v_line_total_cost) * 1000.0) / v_new_stock)::bigint
          );
        end if;

        update ingredients
           set current_stock = v_new_stock,
               cost_per_1000_units = v_new_cost_1000,
               updated_at = now()
         where id = v_ing.id;

        insert into ingredient_movements (org_id, branch_id, ingredient_id, movement_type,
                                          quantity_change, stock_after, total_cost,
                                          note, created_by)
        values (v_org, v_po.branch_id, v_ing.id, 'RESTOCK',
                v_add_num, v_new_stock, v_line_total_cost,
                v_note, auth.uid());

        perform _recalc_recipes_using_ingredient(v_ing.id);
      end if;
    end if;

    update purchase_order_items
       set received_qty = v_line.order_qty
     where id = v_line.id;
  end loop;

  update purchase_orders
     set status = 'RECEIVED',
         received_by = auth.uid(),
         received_at = now()
   where id = p_po_id;
end $$;

revoke all on function receive_purchase_order(uuid, text) from public;
grant execute on function receive_purchase_order(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- cancel_purchase_order — Owner only. Releases anti-spam lock if order cancelled.
-- ---------------------------------------------------------------------------

create or replace function cancel_purchase_order(
  p_po_id uuid,
  p_reason text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_po purchase_orders%rowtype;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if v_role <> 'OWNER' then raise exception 'FORBIDDEN'; end if;

  select * into v_po from purchase_orders
    where id = p_po_id and org_id = v_org
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_po.status <> 'ORDERED' then
    raise exception 'CONFLICT:Hanya pesanan berstatus ORDERED yang dapat dibatalkan';
  end if;

  update purchase_orders
     set status = 'CANCELLED',
         notes = coalesce(nullif(trim(p_reason), ''), notes)
   where id = p_po_id;
end $$;

revoke all on function cancel_purchase_order(uuid, text) from public;
grant execute on function cancel_purchase_order(uuid, text) to authenticated;

-- =============================================================================
-- POS Shifts & Blind Cash Count RPCs (v4)
-- =============================================================================

create or replace function open_pos_shift(
  p_branch_id uuid,
  p_opening_cash bigint default 0,
  p_shift_label text default 'Shift Pagi',
  p_notes text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_user_name text;
  v_shift_id uuid;
  v_existing uuid;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if v_role = 'CASHIER' and p_branch_id <> auth_branch_id() then
    raise exception 'FORBIDDEN';
  end if;
  if not exists (
    select 1 from branches where id = p_branch_id and org_id = v_org and is_active
  ) then
    raise exception 'NOT_FOUND';
  end if;
  if p_opening_cash is null or p_opening_cash < 0 then
    raise exception 'VALIDATION:Modal awal laci tidak boleh negatif';
  end if;

  select id into v_existing
    from pos_shifts
   where branch_id = p_branch_id
     and status = 'OPEN'
   limit 1;

  if v_existing is not null then
    raise exception 'CONFLICT:Cabang ini masih memiliki shift aktif. Tutup shift sebelumnya terlebih dahulu.';
  end if;

  select coalesce(nullif(trim(full_name), ''), 'Kasir')
    into v_user_name
    from profiles
   where id = auth.uid();

  insert into pos_shifts (
    org_id, branch_id, opened_by, opened_by_name,
    shift_label, status, business_date, opened_at,
    opening_cash, notes
  )
  values (
    v_org, p_branch_id, auth.uid(), coalesce(v_user_name, 'Kasir'),
    coalesce(nullif(trim(p_shift_label), ''), 'Shift Pagi'),
    'OPEN', wib_date(now()), now(),
    p_opening_cash, nullif(trim(p_notes), '')
  )
  returning id into v_shift_id;

  return v_shift_id;
end $$;

revoke all on function open_pos_shift(uuid, bigint, text, text) from public;
grant execute on function open_pos_shift(uuid, bigint, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- record_shift_cash_movement — Petty cash in/out during active shift
-- ---------------------------------------------------------------------------

create or replace function record_shift_cash_movement(
  p_shift_id uuid,
  p_movement_type text,
  p_amount bigint,
  p_reason text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_shift pos_shifts%rowtype;
  v_user_name text;
  v_mov_id uuid;
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if p_movement_type not in ('CASH_IN', 'CASH_OUT') then
    raise exception 'VALIDATION:Jenis kas laci harus CASH_IN atau CASH_OUT';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'VALIDATION:Nominal kas laci harus lebih dari 0';
  end if;
  if p_reason is null or length(trim(p_reason)) < 3 then
    raise exception 'VALIDATION:Keterangan kas laci wajib diisi minimal 3 karakter';
  end if;

  select * into v_shift
    from pos_shifts
   where id = p_shift_id and org_id = v_org
   for update;

  if not found then raise exception 'NOT_FOUND'; end if;
  if v_role = 'CASHIER' and v_shift.branch_id <> auth_branch_id() then
    raise exception 'FORBIDDEN';
  end if;
  if v_shift.status <> 'OPEN' then
    raise exception 'CONFLICT:Shift sudah ditutup, tidak dapat menambah mutasi kas laci';
  end if;

  select coalesce(nullif(trim(full_name), ''), 'Kasir')
    into v_user_name
    from profiles
   where id = auth.uid();

  insert into shift_cash_movements (
    org_id, branch_id, shift_id, movement_type, amount, reason,
    created_by, created_by_name
  )
  values (
    v_org, v_shift.branch_id, v_shift.id, p_movement_type, p_amount, trim(p_reason),
    auth.uid(), coalesce(v_user_name, 'Kasir')
  )
  returning id into v_mov_id;

  if p_movement_type = 'CASH_IN' then
    update pos_shifts
       set total_cash_in = total_cash_in + p_amount
     where id = v_shift.id;
  else
    update pos_shifts
       set total_cash_out = total_cash_out + p_amount
     where id = v_shift.id;
  end if;

  return v_mov_id;
end $$;

revoke all on function record_shift_cash_movement(uuid, text, bigint, text) from public;
grant execute on function record_shift_cash_movement(uuid, text, bigint, text) to authenticated;

-- ---------------------------------------------------------------------------
-- close_pos_shift — Blind cash count close + Z-Report snapshot
-- ---------------------------------------------------------------------------

create or replace function close_pos_shift(
  p_shift_id uuid,
  p_actual_cash bigint,
  p_notes text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := auth_org_id();
  v_role text := auth_role();
  v_shift pos_shifts%rowtype;
  v_user_name text;
  v_cash_sales bigint := 0;
  v_qris_sales bigint := 0;
  v_transfer_sales bigint := 0;
  v_void_amount bigint := 0;
  v_tx_count int := 0;
  v_void_count int := 0;
  v_cash_in bigint := 0;
  v_cash_out bigint := 0;
  v_expected_cash bigint := 0;
  v_diff bigint := 0;
  v_closed_at timestamptz := now();
begin
  if v_org is null then raise exception 'UNAUTHENTICATED'; end if;
  if p_actual_cash is null or p_actual_cash < 0 then
    raise exception 'VALIDATION:Uang fisik laci tidak boleh negatif';
  end if;

  select * into v_shift
    from pos_shifts
   where id = p_shift_id and org_id = v_org
   for update;

  if not found then raise exception 'NOT_FOUND'; end if;
  if v_role = 'CASHIER' and v_shift.branch_id <> auth_branch_id() then
    raise exception 'FORBIDDEN';
  end if;
  if v_shift.status <> 'OPEN' then
    raise exception 'CONFLICT:Shift ini sudah ditutup sebelumnya';
  end if;

  select
    coalesce(sum(case when status = 'COMPLETED' and payment_method = 'CASH' then total_revenue else 0 end), 0)::bigint,
    coalesce(sum(case when status = 'COMPLETED' and payment_method in ('QRIS','QRIS_SIM') then total_revenue else 0 end), 0)::bigint,
    coalesce(sum(case when status = 'COMPLETED' and payment_method = 'TRANSFER' then total_revenue else 0 end), 0)::bigint,
    coalesce(sum(case when status = 'VOID' then total_revenue else 0 end), 0)::bigint,
    coalesce(count(*) filter (where status = 'COMPLETED'), 0)::int,
    coalesce(count(*) filter (where status = 'VOID'), 0)::int
  into v_cash_sales, v_qris_sales, v_transfer_sales, v_void_amount, v_tx_count, v_void_count
  from transactions
  where org_id = v_org
    and shift_id = v_shift.id;

  select
    coalesce(sum(case when movement_type = 'CASH_IN' then amount else 0 end), 0)::bigint,
    coalesce(sum(case when movement_type = 'CASH_OUT' then amount else 0 end), 0)::bigint
  into v_cash_in, v_cash_out
  from shift_cash_movements
  where org_id = v_org
    and shift_id = v_shift.id;

  v_expected_cash := v_shift.opening_cash + v_cash_sales + v_cash_in - v_cash_out;
  v_diff := p_actual_cash - v_expected_cash;

  select coalesce(nullif(trim(full_name), ''), 'Kasir')
    into v_user_name
    from profiles
   where id = auth.uid();

  update pos_shifts
     set status = 'CLOSED',
         closed_by = auth.uid(),
         closed_by_name = coalesce(v_user_name, 'Kasir'),
         closed_at = v_closed_at,
         expected_cash = v_expected_cash,
         actual_cash = p_actual_cash,
         cash_difference = v_diff,
         total_cash_sales = v_cash_sales,
         total_qris_sales = v_qris_sales,
         total_transfer_sales = v_transfer_sales,
         total_void_amount = v_void_amount,
         total_transactions = v_tx_count,
         total_void_count = v_void_count,
         total_cash_in = v_cash_in,
         total_cash_out = v_cash_out,
         notes = case
           when nullif(trim(p_notes), '') is not null and notes is not null then notes || E'\n' || trim(p_notes)
           when nullif(trim(p_notes), '') is not null then trim(p_notes)
           else notes
         end
   where id = v_shift.id;

  return jsonb_build_object(
    'id', v_shift.id,
    'branch_id', v_shift.branch_id,
    'shift_label', v_shift.shift_label,
    'opened_by_name', v_shift.opened_by_name,
    'closed_by_name', coalesce(v_user_name, 'Kasir'),
    'opened_at', v_shift.opened_at,
    'closed_at', v_closed_at,
    'opening_cash', v_shift.opening_cash,
    'total_cash_sales', v_cash_sales,
    'total_qris_sales', v_qris_sales,
    'total_transfer_sales', v_transfer_sales,
    'total_revenue', v_cash_sales + v_qris_sales + v_transfer_sales,
    'total_cash_in', v_cash_in,
    'total_cash_out', v_cash_out,
    'expected_cash', v_expected_cash,
    'actual_cash', p_actual_cash,
    'cash_difference', v_diff,
    'total_transactions', v_tx_count,
    'total_void_count', v_void_count,
    'total_void_amount', v_void_amount
  );
end $$;

revoke all on function close_pos_shift(uuid, bigint, text) from public;
grant execute on function close_pos_shift(uuid, bigint, text) to authenticated;
