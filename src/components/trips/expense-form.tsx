"use client"

import { DateInput } from "@/components/date-input"
import { FormActionBar } from "@/components/form-action-bar"
import { useEffect, useMemo, useState } from "react"
import { AddPersonChip } from "./add-person-chip"
import { useIsDesktop } from "@/hooks/use-media-query"
import { fetchDayRate, roundRate, type DayRate } from "@/lib/fx"
import { formatDate } from "@/lib/date"
import { Check, Landmark, Loader2, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { MemberAvatar } from "@/components/member-avatar"
import { CurrencySelect } from "./currency-select"
import { CATEGORIES } from "@/lib/categories"
import { baseTotal, formatMoney, fromCents, rateFor, refundRatio, toCents } from "@/lib/money"
import { computeShares } from "@/lib/split"
import { createClient } from "@/lib/supabase/client"
import type { Expense, Member, SplitMode, Trip } from "@/lib/types"
import { cn } from "@/lib/utils"

const today = () => {
  const d = new Date()
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}

export function ExpenseForm({
  trip,
  members: baseMembers,
  expense,
  isRefund = false,
  refundSource,
  defaultPayer,
  defaultCurrency,
  onDone,
  onCurrencyUsed,
  onMemberAdded,
  onSettledChange,
  onAddRefund,
}: {
  trip: Trip
  members: Member[]
  expense?: Expense | null
  isRefund?: boolean
  refundSource?: Expense
  defaultPayer?: string
  defaultCurrency?: string
  onDone: (saved: boolean) => void
  onCurrencyUsed?: (currency: string) => void
  onMemberAdded?: () => void
  onSettledChange?: () => void
  onAddRefund?: (expense: Expense) => void
}) {
  // On phones, don't pop the keyboard while the sheet is opening — it shoves the sheet up.
  const isDesktop = useIsDesktop()
  // People added from inside the form show up immediately.
  const [added, setAdded] = useState<Member[]>([])
  const members = useMemo(
    () => [...baseMembers, ...added.filter((a) => !baseMembers.some((m) => m.id === a.id))],
    [baseMembers, added]
  )
  const currencyOptions = useMemo(
    () => [trip.base_currency, ...Object.keys(trip.fx_rates ?? {})],
    [trip.base_currency, trip.fx_rates]
  )

  const initial = expense ?? refundSource
  const [amount, setAmount] = useState(expense ? String(expense.amount) : "")
  const [refund, setRefund] = useState(expense?.refund_amount ? String(expense.refund_amount) : "")
  const [currency, setCurrency] = useState(initial?.currency ?? defaultCurrency ?? currencyOptions[0])
  const [fxRate, setFxRate] = useState(() => {
    const rate = refundSource ? roundRate(baseTotal(refundSource) / Number(refundSource.amount)) : expense?.fx_rate
    return String(rate ?? rateFor(currency, trip.base_currency, trip.fx_rates))
  })
  const [description, setDescription] = useState(initial?.description ?? "")
  const [category, setCategory] = useState(initial?.category ?? "food")
  const [paidBy, setPaidBy] = useState(initial?.paid_by ?? defaultPayer ?? baseMembers[0]?.id)
  const [spentAt, setSpentAt] = useState(expense?.spent_at ?? today())
  // "auto": use that day's market rate; "manual": keep what's typed / stored.
  const [rateMode, setRateMode] = useState<"auto" | "manual">(initial ? "manual" : "auto")
  // Final amount actually charged in the trip currency (bank statement), optional.
  const [baseAmount, setBaseAmount] = useState(expense?.base_amount ? String(expense.base_amount) : "")
  const [showBase, setShowBase] = useState(Boolean(expense?.base_amount))
  const [dayRate, setDayRate] = useState<{ key: string; info: DayRate | null } | null>(null)
  const [notes, setNotes] = useState(expense?.notes ?? "")
  const [mode, setMode] = useState<SplitMode>(refundSource ? "exact" : expense?.split_mode ?? "equal")
  const [selected, setSelected] = useState<string[]>(
    initial ? initial.expense_splits.map((s) => s.member_id) : baseMembers.map((m) => m.id)
  )
  const [inputs, setInputs] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    for (const s of expense?.expense_splits ?? []) {
      init[s.member_id] = String(expense?.split_mode === "shares" ? (s.weight ?? 1) : s.share)
    }
    return init
  })
  const [saving, setSaving] = useState(false)
  const [settled, setSettled] = useState<Set<string>>(
    () => new Set((expense?.expense_splits ?? []).filter((s) => s.settled_at).map((s) => s.member_id))
  )
  const [settling, setSettling] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  const amountNum = Number(amount) || 0
  const refundAmount = Number(refund)
  const previousRefund = Number(expense?.refund_amount ?? 0)
  const refundChanged = refundAmount !== previousRefund
  const netAmount = fromCents(toCents(amountNum) - toCents(refundAmount))
  // No amount → a note / remark: no split, no effect on balances.
  const isNote = !isRefund && amountNum <= 0
  const entryName = isRefund ? "Refund" : "Expense"
  const orderedSelected = members.map((m) => m.id).filter((id) => selected.includes(id))
  const numericInputs = Object.fromEntries(
    orderedSelected.map((id) => [id, inputs[id] === undefined || inputs[id] === "" ? (mode === "shares" ? 1 : 0) : Number(inputs[id])])
  )
  const shares = computeShares(amountNum, mode, orderedSelected, numericInputs)
  const shareSumCents = Object.values(shares).reduce((s, v) => s + toCents(v), 0)
  const diffCents = toCents(amountNum) - shareSumCents
  const isForeign = currency !== trip.base_currency
  const estimated = amountNum * (Number(fxRate) || 0)
  const statementSet = isForeign && Number(baseAmount) > 0
  const statementDiff = statementSet ? Math.round((Number(baseAmount) - estimated) * 100) / 100 : 0
  const rateKey = `${currency}|${spentAt}`
  const rateLoading = isForeign && rateMode === "auto" && dayRate?.key !== rateKey
  const returnDetailsChanged = isRefund && expense && (
    expense.paid_by !== paidBy || expense.currency !== currency ||
    Number(expense.fx_rate) !== (isForeign ? Number(fxRate) : 1) ||
    Number(expense.base_amount ?? 0) !== (statementSet ? Number(baseAmount) : 0) ||
    expense.expense_splits.length !== orderedSelected.length ||
    expense.expense_splits.some((s) => Number(s.share) !== shares[s.member_id])
  )
  const settlementDisabled = !!settling || refundChanged || returnDetailsChanged || saving || deleting

  useEffect(() => {
    if (!isForeign || rateMode !== "auto" || !spentAt) return
    let cancelled = false
    const key = `${currency}|${spentAt}`
    fetchDayRate(currency, trip.base_currency, spentAt).then((info) => {
      if (cancelled) return
      setDayRate({ key, info })
      setFxRate(String(info ? roundRate(info.rate) : rateFor(currency, trip.base_currency, trip.fx_rates)))
    })
    return () => {
      cancelled = true
    }
  }, [currency, spentAt, rateMode, isForeign, trip.base_currency, trip.fx_rates])

  function changeDate(d: string) {
    setSpentAt(d)
    if (isForeign) setRateMode("auto")
  }

  function changeAmount(value: string) {
    setAmount(value)
    if (!refundSource || mode !== "exact") return

    const weights = Object.fromEntries(refundSource.expense_splits.map((s) => [s.member_id, Number(s.share)]))
    const selectedWeights = Object.fromEntries(orderedSelected.map((id) => [id, weights[id] ?? 0]))
    const scaled = computeShares(Number(value), "shares", orderedSelected, selectedWeights)
    setInputs(Object.fromEntries(Object.entries(scaled).map(([id, share]) => [id, String(share)])))
  }

  function toggleMember(id: string) {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  }

  function changeCurrency(c: string) {
    setCurrency(c)
    setFxRate(String(rateFor(c, trip.base_currency, trip.fx_rates)))
    setRateMode("auto")
  }

  const counterparties = orderedSelected.filter((id) => id !== paidBy && (!isRefund || shares[id] > 0))
  const savedSplitIds = new Set((expense?.expense_splits ?? []).map((s) => s.member_id))

  /** Toggle "paid back". On a saved expense this is stored right away — anyone in the trip can do it. */
  async function setPaidBack(ids: string[], value: boolean) {
    ids = ids.filter((id) => settled.has(id) !== value)
    if (ids.length === 0) return
    const next = new Set(settled)
    ids.forEach((id) => (value ? next.add(id) : next.delete(id)))
    setSettled(next)
    const live = expense ? ids.filter((id) => savedSplitIds.has(id) && expense.paid_by === paidBy) : []
    if (!expense || live.length === 0) return
    setSettling(ids.length > 1 ? "all" : ids[0])
    const update = createClient()
      .from("expense_splits")
      .update({
        settled_at: value ? new Date().toISOString() : null,
        settled_refund_ratio: value ? refundRatio(expense) : null,
      })
      .eq("expense_id", expense.id)
      .in("member_id", live)
    const { error } = await (value ? update.is("settled_at", null) : update.not("settled_at", "is", null))
    setSettling(null)
    if (error) {
      setSettled(settled)
      return toast.error(error.message)
    }
    const name = (id: string) => members.find((m) => m.id === id)?.display_name ?? "Someone"
    if (isRefund) {
      toast.success(value ? "Refund shares marked returned" : "Refund return undone")
    } else {
      toast.success(
        ids.length > 1
          ? value ? "Marked as settled" : "Marked as not settled"
          : value ? `${name(ids[0])} paid back` : `${name(ids[0])} not paid back yet`
      )
    }
    onSettledChange?.()
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!description.trim()) return toast.error(isNote ? "Write the note" : "Add a description")
    if (isRefund && !(amountNum > 0)) return toast.error("Enter a refund amount")
    if (!paidBy) return toast.error(isNote ? "Choose who added it" : isRefund ? "Choose who received the refund" : "Choose who paid")
    if (!Number.isFinite(refundAmount) || refundAmount < 0 || refundAmount > amountNum) {
      return toast.error("Refund must be between zero and the expense amount")
    }
    if (!isNote && orderedSelected.length === 0) return toast.error("Pick at least one person to split with")
    if (!isNote && diffCents !== 0) return toast.error("Split amounts must add up to the total")
    const rate = isForeign && !isNote ? Number(fxRate) : 1
    if (!(rate > 0)) return toast.error("Enter a valid exchange rate")

    setSaving(true)
    const supabase = createClient()
    const params = {
      p_trip_id: trip.id,
      p_expense_id: expense?.id ?? null,
      p_description: description.trim(),
      p_category: category,
      p_amount: isNote ? 0 : amountNum,
      p_currency: currency,
      p_fx_rate: rate,
      p_base_amount: isForeign && !isNote && Number(baseAmount) > 0 ? Number(baseAmount) : null,
      p_paid_by: paidBy,
      p_split_mode: mode,
      p_spent_at: spentAt,
      p_notes: notes.trim() || null,
      p_splits: isNote ? [] : orderedSelected.map((id) => ({
        member_id: id,
        share: shares[id] ?? 0,
        weight: mode === "shares" ? numericInputs[id] : null,
        settled: id !== paidBy && savedSplitIds.has(id) && expense?.paid_by === paidBy
          ? null
          : id !== paidBy && settled.has(id) && (!isRefund || !expense || expense.paid_by === paidBy),
      })),
    }
    const { error } = await (isRefund
      ? supabase.rpc("save_refund", params)
      : supabase.rpc("save_expense", {
        ...params,
        p_refund_amount: refundChanged ? refundAmount : null,
        p_previous_refund_amount: expense ? previousRefund : null,
      }))
    setSaving(false)
    if (error) return toast.error(error.message)
    onCurrencyUsed?.(currency)
    toast.success(refundChanged
      ? refundAmount > 0 ? "Refund saved" : "Refund cleared"
      : `${entryName} ${expense ? "updated" : "added"}`)
    onDone(true)
  }

  async function remove() {
    if (!expense) return
    if (!confirm(`Delete “${expense.description}”?`)) return
    setDeleting(true)
    const { error } = await createClient().from("expenses").delete().eq("id", expense.id)
    setDeleting(false)
    if (error) return toast.error(error.message)
    toast.success(`${entryName} deleted`)
    onDone(true)
  }

  return (
    <form onSubmit={save} className="min-w-0 space-y-5">
      {/* Amount */}
      <div className="rounded-xl bg-muted/60 p-4">
        <Label htmlFor="amount" className="text-xs text-muted-foreground">{isRefund ? "Refund amount" : "Amount"}</Label>
        <div className="mt-1 flex items-center gap-2">
          <CurrencySelect value={currency} onChange={changeCurrency} options={currencyOptions} className="h-12 bg-background" />
          <Input
            id="amount"
            type="number"
            inputMode="decimal"
            step="0.01"
            min={isRefund ? "0.01" : "0"}
            required={isRefund}
            autoFocus={!expense && isDesktop}
            placeholder="0.00"
            value={amount}
            onChange={(e) => changeAmount(e.target.value)}
            className="h-12 bg-background text-2xl font-semibold tabular-nums md:text-2xl"
          />
        </div>
        {refundSource && currency === refundSource.currency ? (
          <Button type="button" variant="link" className="mt-1 h-auto px-0 py-1 text-xs" onClick={() => changeAmount(String(refundSource.amount))}>
            Use original amount ({formatMoney(Number(refundSource.amount), refundSource.currency)})
          </Button>
        ) : null}
        {isNote ? (
          <p className="mt-2 text-xs text-muted-foreground">No amount? It&apos;ll be saved as a note — handy for reminders and remarks.</p>
        ) : null}
        {isForeign && !isNote ? (
          <div className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
            <span className="shrink-0">1 {currency} =</span>
            <Input
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              value={fxRate}
              onChange={(e) => {
                setFxRate(e.target.value)
                setRateMode("manual")
              }}
              className="h-8 w-24 bg-background"
              aria-label="Exchange rate"
            />
            <span className="shrink-0">{trip.base_currency}</span>
            <span className="ml-auto shrink-0 font-medium text-foreground tabular-nums">
              {statementSet ? "" : "≈ "}
              {formatMoney(statementSet ? Number(baseAmount) : estimated, trip.base_currency)}
            </span>
          </div>
        ) : null}
        {isForeign && !isNote ? (
          <div className="mt-1.5 flex min-h-5 items-center gap-1.5 text-xs text-muted-foreground">
            {rateMode === "manual" ? (
              <>
                <span>Custom rate ·</span>
                <button type="button" className="font-medium text-foreground hover:underline" onClick={() => setRateMode("auto")}>
                  Use rate for {formatDate(spentAt)}
                </button>
              </>
            ) : rateLoading ? (
              <>
                <Loader2 className="size-3 animate-spin" /> Getting rate for {formatDate(spentAt)}…
              </>
            ) : dayRate?.info ? (
              <>
                <Check className="size-3" />
                {dayRate.info.latest
                  ? "Latest rate (date is today or later)"
                  : dayRate.info.date === spentAt
                    ? `Rate for ${formatDate(spentAt)}`
                    : `Rate for ${formatDate(spentAt)} (from ${formatDate(dayRate.info.date)})`}
              </>
            ) : (
              <span className="text-amber-600 dark:text-amber-400">Couldn&apos;t get that day&apos;s rate — using the trip rate. You can type one.</span>
            )}
          </div>
        ) : null}
        {isForeign && !isNote ? (
          showBase ? (
            <div className="mt-3 space-y-1.5 border-t pt-3">
              <Label htmlFor="base-amount" className="text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <Landmark className="size-3.5" /> {isRefund ? "Bank statement refund" : "Bank statement amount"} ({trip.base_currency})
                </span>
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id="base-amount"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  placeholder={estimated > 0 ? estimated.toFixed(2) : "0.00"}
                  value={baseAmount}
                  onChange={(e) => setBaseAmount(e.target.value)}
                  className="h-10 bg-background tabular-nums"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="shrink-0 text-muted-foreground"
                  onClick={() => {
                    setBaseAmount("")
                    setShowBase(false)
                  }}
                >
                  Clear
                </Button>
              </div>
              {statementSet && amountNum > 0 ? (
                <p className="text-xs text-muted-foreground">
                  Effective rate {roundRate(Number(baseAmount) / amountNum)} ·{" "}
                  <span className={cn(statementDiff > 0 ? "text-negative" : statementDiff < 0 ? "text-positive" : "")}>
                    {statementDiff === 0
                      ? "matches the estimate"
                      : `${formatMoney(statementDiff, trip.base_currency, { signed: true })} vs estimate`}
                  </span>
                  . Balances use this amount.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {isRefund ? "Shares are scaled to the exact amount received." : "Use the exact amount charged — shares are scaled to match it."}
                </p>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowBase(true)}
              className="mt-3 flex w-full items-center gap-3 rounded-xl border border-dashed border-foreground/25 bg-background px-3 py-2.5 text-left transition hover:border-foreground/50 hover:bg-muted active:scale-[0.99]"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted">
                <Landmark className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">Match bank statement</span>
                <span className="block text-xs text-muted-foreground">
                  {isRefund ? "Received" : "Charged"} a different {trip.base_currency} amount? Enter the exact figure.
                </span>
              </span>
              <Plus className="size-4 shrink-0 text-muted-foreground" />
            </button>
          )
        ) : null}
      </div>

      {expense && !isRefund && Number(expense.amount) > 0 && onAddRefund ? (
        <Button type="button" variant="outline" onClick={() => onAddRefund(expense)} disabled={saving || deleting || !!settling}>
          <Plus /> Refund
        </Button>
      ) : null}

      {previousRefund > 0 ? (
        <div className="space-y-2 rounded-xl border p-4">
          <Label htmlFor="refund-amount">Refund recorded on this expense ({currency})</Label>
          <div className="flex items-center gap-2">
            <Input
              id="refund-amount"
              type="number"
              inputMode="decimal"
              min="0"
              max={Math.max(0, amountNum)}
              step="0.01"
              placeholder="0.00"
              value={refund}
              onChange={(e) => setRefund(e.target.value)}
              aria-describedby="refund-help"
              className="h-10 min-w-0 tabular-nums"
            />
            <Button type="button" variant="outline" onClick={() => setRefund(amount)} disabled={isNote}>
              Use full amount
            </Button>
          </div>
          <p id="refund-help" className="text-xs text-muted-foreground">
            Enter the total returned to the payer. The refund reduces everyone&apos;s share proportionally.
          </p>
          {refundAmount > 0 && netAmount >= 0 ? (
            <p className="text-sm font-medium">After refund {formatMoney(netAmount, currency)}</p>
          ) : null}
        </div>
      ) : null}

      {/* Description + category */}
      <div className="space-y-2">
        <Label htmlFor="description">{isRefund ? "What was refunded?" : "What for?"}</Label>
        <Input
          id="description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={isRefund ? "Hotel deposit" : "Dinner at the old town"}
          maxLength={200}
          className="h-11"
          required
        />
        <div className="grid grid-cols-4 gap-2 pt-1">
          {CATEGORIES.map((c) => {
            const Icon = c.icon
            const active = category === c.id
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setCategory(c.id)}
                aria-pressed={active}
                className={cn(
                  "flex min-w-0 flex-col items-center gap-1 rounded-xl border px-1 py-2 text-xs transition",
                  active ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted"
                )}
              >
                <Icon className="size-4" />
                <span className="w-full truncate text-center">{c.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Paid by */}
      <div className="space-y-2">
        <Label>{isNote ? "Added by" : isRefund ? "Received by" : "Paid by"}</Label>
        <div className="flex flex-wrap gap-2">
          {members.map((m) => {
            const active = paidBy === m.id
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setPaidBy(m.id)}
                aria-pressed={active}
                className={cn(
                  "flex items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-sm transition",
                  active ? "border-primary bg-accent ring-2 ring-primary/15" : "hover:bg-muted"
                )}
              >
                <MemberAvatar member={m} className="size-7" />
                {m.display_name}
              </button>
            )
          })}
          <AddPersonChip
            tripId={trip.id}
            onAdded={(m) => {
              setAdded((a) => [...a, m])
              setSelected((sel) => [...sel, m.id])
              onMemberAdded?.()
            }}
          />
        </div>
      </div>

      {/* Split */}
      {!isNote ? (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <Label>{isRefund ? "Share refund with" : "Split between"}</Label>
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={mode}
            onValueChange={(v) => v && setMode(v as SplitMode)}
          >
            <ToggleGroupItem value="equal" className="px-3">Equal</ToggleGroupItem>
            <ToggleGroupItem value="exact" className="px-3">Exact</ToggleGroupItem>
            <ToggleGroupItem value="shares" className="px-3">Shares</ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div className="flex gap-2 text-xs">
          <button type="button" className="text-primary hover:underline" onClick={() => setSelected(members.map((m) => m.id))}>
            Select all
          </button>
          <span className="text-muted-foreground">·</span>
          <button type="button" className="text-primary hover:underline" onClick={() => setSelected([])}>
            Clear
          </button>
          <span className="ml-auto text-muted-foreground">
            {orderedSelected.length} of {members.length} people
          </span>
        </div>

        <ul className="divide-y overflow-hidden rounded-xl border">
          {members.map((m) => {
            const active = selected.includes(m.id)
            return (
              <li key={m.id} className={cn("flex items-center gap-3 px-3 py-2.5 transition", !active && "opacity-60")}>
                <button
                  type="button"
                  onClick={() => toggleMember(m.id)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  aria-pressed={active}
                >
                  <span
                    className={cn(
                      "grid size-5 shrink-0 place-items-center rounded-md border transition",
                      active ? "border-primary bg-primary text-primary-foreground" : "bg-background"
                    )}
                  >
                    {active ? <Check className="size-3.5" /> : null}
                  </span>
                  <MemberAvatar member={m} className="size-7" />
                  <span className="truncate text-sm font-medium">{m.display_name}</span>
                </button>

                {active && mode !== "equal" ? (
                  <Input
                    type="number"
                    inputMode="decimal"
                    step={mode === "shares" ? "0.5" : "0.01"}
                    min="0"
                    value={inputs[m.id] ?? ""}
                    placeholder={mode === "shares" ? "1" : "0.00"}
                    onChange={(e) => setInputs((s) => ({ ...s, [m.id]: e.target.value }))}
                    className="h-9 w-20 text-right tabular-nums"
                    aria-label={`${m.display_name} ${mode === "shares" ? "shares" : "amount"}`}
                  />
                ) : null}

                <span className="w-20 shrink-0 text-right text-sm tabular-nums text-muted-foreground">
                  {active ? formatMoney(shares[m.id] ?? 0, currency) : "—"}
                </span>
              </li>
            )
          })}
        </ul>

        {mode === "exact" && amountNum > 0 && diffCents !== 0 ? (
          <p className="text-sm text-destructive">
            {diffCents > 0
              ? `${formatMoney(diffCents / 100, currency)} left to assign`
              : `${formatMoney(-diffCents / 100, currency)} over the total`}
          </p>
        ) : null}
      </div>
      ) : null}

      {/* Paid back */}
      {!isNote && counterparties.length > 0 ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label>{isRefund ? "Refund returned" : "Paid back"}</Label>
            {counterparties.every((id) => settled.has(id)) ? (
              <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={() => setPaidBack(counterparties, false)} disabled={settlementDisabled}>
                {isRefund ? "Undo all returns" : "Mark not settled"}
              </button>
            ) : (
              <button type="button" className="text-xs font-medium hover:underline" onClick={() => setPaidBack(counterparties, true)} disabled={settlementDisabled}>
                {settling === "all" ? "Saving…" : isRefund ? "Mark all returned" : "Mark all settled"}
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {counterparties.map((id) => {
              const m = members.find((x) => x.id === id)
              if (!m) return null
              const on = settled.has(id)
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPaidBack([id], !on)}
                  disabled={settlementDisabled}
                  aria-pressed={on}
                  className={cn(
                    "flex items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-sm transition",
                    on ? "bg-muted text-muted-foreground hover:bg-muted/70" : "text-muted-foreground hover:bg-muted"
                  )}
                >
                  <MemberAvatar member={m} className={cn("size-6", on && "grayscale")} />
                  <span className={cn(on && "line-through")}>{m.display_name}</span>
                  {isRefund ? <span className={cn("tabular-nums", on && "line-through")}>{formatMoney(shares[id], currency)}</span> : null}
                  {settling === id ? <Loader2 className="size-3.5 animate-spin" /> : on ? <Check className="size-3.5" /> : null}
                </button>
              )
            })}
          </div>
          <p className="text-xs text-muted-foreground">
            {isRefund ? (returnDetailsChanged
              ? "Save your changes before marking a return."
              : "Tap each person after their share is sent back as a separate payment.") : refundChanged ? "Save the refund before marking a repayment." : (
              <>
                Tap a person once they&apos;ve paid {members.find((m) => m.id === paidBy)?.display_name ?? "the payer"} back for this.
                {expense ? " Saved instantly — anyone on the trip can mark it." : ""}
              </>
            )}
          </p>
        </div>
      ) : null}

      {/* Date + notes */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="spent-at">Date</Label>
          <DateInput id="spent-at" value={spentAt} onChange={changeDate} required />
        </div>
        <div className="space-y-2 sm:col-span-2">
          <Label htmlFor="notes">Notes <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Textarea id="notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
        </div>
      </div>

      {/* Action bar: stays pinned to the bottom of the sheet / dialog while scrolling */}
      <FormActionBar>
        {expense ? (
          <Button type="button" variant="outline" size="lg" className="h-12" onClick={remove} disabled={deleting || saving || !!settling} aria-label={isRefund ? "Delete refund" : "Delete expense"}>
            {deleting ? <Loader2 className="animate-spin" /> : <Trash2 className="text-destructive" />}
          </Button>
        ) : null}
        <Button type="submit" size="lg" className="h-12 flex-1 text-base" disabled={saving || deleting || !!settling}>
          {saving ? <Loader2 className="animate-spin" /> : null}
          {isNote ? (expense ? "Save note" : "Add note") : expense ? "Save changes" : isRefund ? "Add refund" : "Add expense"}
        </Button>
      </FormActionBar>
    </form>
  )
}
