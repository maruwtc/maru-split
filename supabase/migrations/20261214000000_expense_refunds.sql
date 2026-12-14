alter table public.expenses
  add column refund_amount numeric(14, 2) not null default 0,
  add constraint expenses_refund_amount_check check (refund_amount >= 0 and refund_amount <= amount);

alter table public.expense_splits
  add column settled_refund_ratio numeric check (settled_refund_ratio between 0 and 1);

drop function public.save_expense(uuid, uuid, text, text, numeric, text, numeric, uuid, text, date, text, jsonb, numeric);

create function public.save_expense(
  p_trip_id uuid,
  p_expense_id uuid,
  p_description text,
  p_category text,
  p_amount numeric,
  p_currency text,
  p_fx_rate numeric,
  p_paid_by uuid,
  p_split_mode text,
  p_spent_at date,
  p_notes text,
  p_splits jsonb,
  p_base_amount numeric default null,
  p_refund_amount numeric default null,
  p_previous_refund_amount numeric default null
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := p_expense_id;
  v_total numeric;
  v_refund numeric;
  v_keep_settled uuid[];
  v_is_note boolean := coalesce(p_amount, 0) = 0;
begin
  if p_refund_amount is not null and (
    p_refund_amount = 'NaN'::numeric or p_refund_amount < 0
    or p_refund_amount > coalesce(p_amount, 0) or p_refund_amount <> round(p_refund_amount, 2)
  ) then
    raise exception 'Refund must be between zero and the expense amount, with at most two decimal places';
  end if;

  if v_is_note then
    p_splits := '[]'::jsonb;
  else
    select coalesce(sum((s ->> 'share')::numeric), 0) into v_total
    from jsonb_array_elements(p_splits) s;
    if jsonb_array_length(p_splits) = 0 then
      raise exception 'Select at least one person to split with';
    end if;
    if abs(v_total - p_amount) > 0.009 then
      raise exception 'Split total (%) does not match amount (%)', v_total, p_amount;
    end if;
  end if;

  if v_id is null then
    insert into public.expenses (trip_id, description, category, amount, currency, fx_rate, paid_by, split_mode, spent_at, notes, base_amount, refund_amount)
    values (p_trip_id, p_description, p_category, coalesce(p_amount, 0), upper(p_currency), p_fx_rate, p_paid_by, p_split_mode, p_spent_at, p_notes,
            case when v_is_note then null else nullif(p_base_amount, 0) end, coalesce(p_refund_amount, 0))
    returning id, refund_amount into v_id, v_refund;
  else
    update public.expenses set
      description = p_description,
      category = p_category,
      amount = coalesce(p_amount, 0),
      currency = upper(p_currency),
      fx_rate = p_fx_rate,
      paid_by = p_paid_by,
      split_mode = p_split_mode,
      spent_at = p_spent_at,
      notes = p_notes,
      base_amount = case when v_is_note then null else nullif(p_base_amount, 0) end,
      refund_amount = coalesce(p_refund_amount, refund_amount),
      updated_at = now()
    where id = v_id and trip_id = p_trip_id
      and (p_previous_refund_amount is null or refund_amount in (p_previous_refund_amount, p_refund_amount))
    returning refund_amount into v_refund;
    if not found then
      raise exception 'Expense could not be saved. Reopen it to check for changes.';
    end if;

    delete from public.expense_splits existing
    where existing.expense_id = v_id and not exists (
      select 1 from jsonb_array_elements(p_splits) s
      where (s ->> 'member_id')::uuid = existing.member_id
    );
  end if;

  -- A null flag keeps the repayment already saved for that person, including concurrent changes.
  select array(select (s ->> 'member_id')::uuid from jsonb_array_elements(p_splits) s where s -> 'settled' = 'null'::jsonb)
  into v_keep_settled;

  insert into public.expense_splits as existing (expense_id, trip_id, member_id, share, weight, settled_at, settled_refund_ratio)
  select v_id, p_trip_id, (s ->> 'member_id')::uuid, (s ->> 'share')::numeric, nullif(s ->> 'weight', '')::numeric,
         case when (s ->> 'settled')::boolean then now() end,
         case when (s ->> 'settled')::boolean then v_refund / nullif(p_amount, 0) end
  from jsonb_array_elements(p_splits) s
  on conflict (expense_id, member_id) do update set
    share = excluded.share,
    weight = excluded.weight,
    settled_at = case
      when existing.member_id = any (v_keep_settled) then existing.settled_at
      when excluded.settled_at is not null then coalesce(existing.settled_at, excluded.settled_at)
    end,
    settled_refund_ratio = case
      when existing.member_id = any (v_keep_settled) then existing.settled_refund_ratio
      when excluded.settled_at is null then null
      when existing.settled_at is not null then coalesce(existing.settled_refund_ratio, 0)
      else excluded.settled_refund_ratio
    end;

  return v_id;
end;
$$;

revoke execute on function public.save_expense(uuid, uuid, text, text, numeric, text, numeric, uuid, text, date, text, jsonb, numeric, numeric, numeric) from public, anon;
grant execute on function public.save_expense(uuid, uuid, text, text, numeric, text, numeric, uuid, text, date, text, jsonb, numeric, numeric, numeric) to authenticated;
