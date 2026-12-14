alter table public.expenses
  add column is_refund boolean not null default false,
  add constraint expenses_refund_entry_check
    check (not is_refund or (amount > 0 and amount <> 'NaN'::numeric and refund_amount = 0));

-- Use the same atomic split handling as an expense. The direction is set only
-- when the refund is created, so a purchase cannot be changed into a refund.
create function public.save_refund(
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
  p_base_amount numeric default null
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_amount is null or p_amount <= 0 or p_amount = 'NaN'::numeric or p_amount <> round(p_amount, 2) then
    raise exception 'Enter a positive refund amount with at most two decimal places';
  end if;
  if p_splits is null or jsonb_typeof(p_splits) <> 'array' then
    raise exception 'Select at least one person to share the refund with';
  end if;

  if p_expense_id is not null then
    perform 1 from public.expenses where id = p_expense_id and trip_id = p_trip_id and is_refund for update;
    if not found then
      raise exception 'Refund not found';
    end if;
  end if;

  v_id := public.save_expense(
    p_trip_id, p_expense_id, p_description, p_category, p_amount, p_currency,
    p_fx_rate, p_paid_by, p_split_mode, p_spent_at, p_notes, p_splits, p_base_amount
  );

  if p_expense_id is null then
    update public.expenses set is_refund = true where id = v_id and trip_id = p_trip_id;
  end if;

  return v_id;
end;
$$;

revoke execute on function public.save_refund(uuid, uuid, text, text, numeric, text, numeric, uuid, text, date, text, jsonb, numeric) from public, anon;
grant execute on function public.save_refund(uuid, uuid, text, text, numeric, text, numeric, uuid, text, date, text, jsonb, numeric) to authenticated;
