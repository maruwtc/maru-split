import type { Expense, Member, Settlement } from "./types"
import { baseTotal, fromCents, netBaseCents, refundRatio, toCents } from "./money"
import { computeShares } from "./split"

export interface MemberBalance {
  memberId: string
  paid: number // base currency
  owed: number // base currency (their share of expenses)
  net: number // >0 => others owe them
}

export interface Transfer {
  from: string
  to: string
  amount: number
}

/**
 * Each person's share converted to base-currency cents, scaled so the shares
 * add up exactly to the expense's base total (largest-remainder rounding).
 */
function baseShares(e: Expense, totalCents: number) {
  const out = new Map<string, number>()
  const amount = Number(e.amount)
  if (!(amount > 0) || e.expense_splits.length === 0) return out
  const raw = e.expense_splits.map((s) => ({ id: s.member_id, v: (Number(s.share) / amount) * totalCents }))
  let rest = totalCents
  for (const r of raw) {
    const f = Math.floor(r.v)
    out.set(r.id, (out.get(r.id) ?? 0) + f)
    rest -= f
  }
  raw
    .map((r, i) => ({ ...r, i, frac: r.v - Math.floor(r.v) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i)
    .forEach((r) => {
      if (rest > 0) {
        out.set(r.id, (out.get(r.id) ?? 0) + 1)
        rest -= 1
      }
    })
  return out
}

export function expenseBalance(e: Expense) {
  const grossCents = toCents(baseTotal(e))
  const ratio = refundRatio(e)
  const totalCents = netBaseCents(grossCents, ratio)
  const grossShares = baseShares(e, grossCents)
  const memberIds = [...grossShares.keys()]
  const weights = Object.fromEntries(grossShares)
  const refunds = new Map<number, Record<string, number>>()

  // Allocate the credit against the original rounded shares so a full refund zeros every share.
  function shareAfterRefund(memberId: string, refundFraction: number) {
    const grossShare = grossShares.get(memberId) ?? 0
    if (refundFraction === 0) return grossShare
    if (!refunds.has(refundFraction)) {
      const refundCents = grossCents - netBaseCents(grossCents, refundFraction)
      refunds.set(refundFraction, computeShares(fromCents(refundCents), "shares", memberIds, weights))
    }
    return grossShare - toCents(refunds.get(refundFraction)?.[memberId] ?? 0)
  }

  const splits = e.expense_splits.map((s) => ({
    memberId: s.member_id,
    shareCents: shareAfterRefund(s.member_id, ratio),
    paidBackCents: s.settled_at && s.member_id !== e.paid_by
      ? shareAfterRefund(s.member_id, Number(s.settled_refund_ratio ?? 0))
      : 0,
  }))
  return { totalCents, splits }
}

export function computeBalances(
  members: Member[],
  expenses: Expense[],
  settlements: Settlement[]
): MemberBalance[] {
  const paid = new Map<string, number>()
  const owed = new Map<string, number>()
  const adj = new Map<string, number>()
  for (const m of members) {
    paid.set(m.id, 0)
    owed.set(m.id, 0)
    adj.set(m.id, 0)
  }

  for (const e of expenses) {
    const direction = e.is_refund ? -1 : 1
    const { totalCents, splits } = expenseBalance(e)
    paid.set(e.paid_by, (paid.get(e.paid_by) ?? 0) + direction * totalCents)
    for (const { memberId, shareCents, paidBackCents } of splits) {
      owed.set(memberId, (owed.get(memberId) ?? 0) + direction * shareCents)
      if (paidBackCents > 0) {
        adj.set(memberId, (adj.get(memberId) ?? 0) + direction * paidBackCents)
        adj.set(e.paid_by, (adj.get(e.paid_by) ?? 0) - direction * paidBackCents)
      }
    }
  }
  for (const s of settlements) {
    const c = toCents(Number(s.amount))
    adj.set(s.from_member, (adj.get(s.from_member) ?? 0) + c)
    adj.set(s.to_member, (adj.get(s.to_member) ?? 0) - c)
  }

  return members.map((m) => {
    const p = paid.get(m.id) ?? 0
    const o = owed.get(m.id) ?? 0
    const a = adj.get(m.id) ?? 0
    return { memberId: m.id, paid: fromCents(p), owed: fromCents(o), net: fromCents(p - o + a) }
  })
}

/** Greedy minimal-ish set of transfers to settle all balances. */
export function suggestTransfers(balances: MemberBalance[]): Transfer[] {
  const creditors = balances
    .filter((b) => toCents(b.net) > 0)
    .map((b) => ({ id: b.memberId, c: toCents(b.net) }))
    .sort((a, b) => b.c - a.c)
  const debtors = balances
    .filter((b) => toCents(b.net) < 0)
    .map((b) => ({ id: b.memberId, c: -toCents(b.net) }))
    .sort((a, b) => b.c - a.c)

  const out: Transfer[] = []
  let i = 0
  let j = 0
  while (i < debtors.length && j < creditors.length) {
    const x = Math.min(debtors[i].c, creditors[j].c)
    if (x > 0) out.push({ from: debtors[i].id, to: creditors[j].id, amount: fromCents(x) })
    debtors[i].c -= x
    creditors[j].c -= x
    if (debtors[i].c === 0) i++
    if (creditors[j].c === 0) j++
  }
  return out
}
