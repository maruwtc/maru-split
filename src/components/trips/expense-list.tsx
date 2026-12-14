"use client"

import { formatDay } from "@/lib/date"
import { Check, Receipt, StickyNote, Undo2 } from "lucide-react"
import { MemberAvatar } from "@/components/member-avatar"
import { expenseBalance } from "@/lib/balances"
import { categoryById } from "@/lib/categories"
import { formatMoney, fromCents, netBaseTotal, toCents } from "@/lib/money"
import type { Expense, Member, Trip } from "@/lib/types"
import { cn } from "@/lib/utils"

const dayLabel = formatDay

export function ExpenseList({
  trip,
  expenses,
  membersById,
  myMemberId,
  onSelect,
}: {
  trip: Trip
  expenses: Expense[]
  membersById: Map<string, Member>
  myMemberId: string | null
  onSelect: (e: Expense) => void
}) {
  if (expenses.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed px-6 py-14 text-center">
        <div className="grid size-12 place-items-center rounded-full bg-accent text-accent-foreground">
          <Receipt className="size-6" />
        </div>
        <div>
          <p className="font-medium">No expenses here</p>
          <p className="text-sm text-muted-foreground">Tap “Add expense” to log the first spend.</p>
        </div>
      </div>
    )
  }

  const groups = new Map<string, Expense[]>()
  for (const e of expenses) {
    const g = groups.get(e.spent_at) ?? []
    g.push(e)
    groups.set(e.spent_at, g)
  }

  return (
    <div className="space-y-5">
      {[...groups.entries()].map(([day, items]) => {
        const dayTotal = items.reduce((s, e) => s + netBaseTotal(e), 0)
        return (
          <section key={day}>
            <div className="mb-2 flex items-baseline justify-between px-1 text-xs font-medium tracking-wide text-muted-foreground">
              <span>{dayLabel(day)}</span>
              <span className="tabular-nums">{formatMoney(dayTotal, trip.base_currency)}</span>
            </div>
            <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
              {items.map((e) => {
                const cat = categoryById(e.category)
                const Icon = cat.icon
                const payer = membersById.get(e.paid_by)
                const participants = e.expense_splits
                  .map((s) => membersById.get(s.member_id))
                  .filter((member) => member !== undefined)
                const participantNames = participants.map((m) => m.display_name).join(", ")
                const splitCount = e.expense_splits.length
                const splitLabel = splitCount === membersById.size
                  ? "everyone"
                  : `${splitCount} ${splitCount === 1 ? "person" : "people"}`
                const mySplit = myMemberId ? e.expense_splits.find((s) => s.member_id === myMemberId) : undefined
                const myShare = Number(mySplit?.share ?? 0)
                const iPaid = myMemberId === e.paid_by
                const others = e.expense_splits.filter((s) => s.member_id !== e.paid_by && Number(s.share) > 0)
                const settledCount = others.filter((s) => s.settled_at).length
                const refund = Number(e.refund_amount ?? 0)
                const netAmount = fromCents(toCents(Number(e.amount)) - toCents(refund))
                const adjusted = refund > 0 || others.some((s) => s.settled_at && Number(s.settled_refund_ratio) > 0)
                const outstanding = adjusted ? expenseBalance(e).splits : null
                const allSettled = others.length > 0 && (outstanding
                  ? outstanding.every((s) => s.memberId === e.paid_by || s.shareCents === s.paidBackCents)
                  : settledCount === others.length)
                // What's still outstanding for me on this expense.
                const net = outstanding
                  ? fromCents(outstanding.reduce((sum, s) => {
                    if (s.memberId === e.paid_by) return sum
                    if (iPaid) return sum + s.shareCents - s.paidBackCents
                    return s.memberId === myMemberId ? s.paidBackCents - s.shareCents : sum
                  }, 0))
                  : iPaid
                    ? others.filter((s) => !s.settled_at).reduce((t, s) => t + Number(s.share), 0)
                    : mySplit && !mySplit.settled_at ? -myShare : 0
                const myNet = e.is_refund ? -net : net
                const mySideSettled = !iPaid && myShare > 0 && Boolean(mySplit?.settled_at) && myNet === 0
                const myAdjustedShare = outstanding?.find((s) => s.memberId === myMemberId)?.shareCents
                const settledLabel = e.is_refund ? "Returned" : "Settled"
                const isForeign = e.currency !== trip.base_currency
                const isNote = Number(e.amount) === 0
                const actor = iPaid ? "You" : payer?.display_name ?? "Someone"
                let splitStatus = splitLabel
                if (e.is_refund && others.length > 0 && !allSettled) {
                  splitStatus = `${settledCount}/${others.length} returned`
                } else if (refund > 0) {
                  splitStatus = netAmount === 0 ? "Fully refunded" : `Refund ${formatMoney(refund, e.currency)}`
                } else if (settledCount > 0 && settledCount < others.length) {
                  splitStatus = `${settledCount}/${others.length} settled`
                }
                return (
                  <li key={e.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(e)}
                      className="flex w-full items-center gap-3 px-3 py-3 text-left transition hover:bg-muted/50 active:bg-muted md:px-4"
                    >
                      <span
                        className={cn(
                          "grid size-10 shrink-0 place-items-center rounded-xl",
                          allSettled ? "bg-muted text-muted-foreground"
                            : isNote ? "bg-yellow-400/20 text-yellow-700 dark:text-yellow-400"
                              : e.is_refund ? "bg-positive/15 text-positive" : cat.className
                        )}
                      >
                        {isNote ? <StickyNote className="size-5" /> : e.is_refund ? <Undo2 className="size-5" /> : <Icon className="size-5" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={cn("block truncate font-medium", allSettled && "text-muted-foreground line-through")}>
                          {e.description}
                        </span>
                        <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                          {payer ? <MemberAvatar member={payer} className={cn("size-4 [&_[data-slot=avatar-fallback]]:text-[8px]", allSettled && "grayscale")} /> : null}
                          {isNote ? (
                            <span className="truncate">
                              {actor}
                              {e.notes ? ` · ${e.notes}` : ""}
                            </span>
                          ) : (
                            <>
                              <span className="truncate">
                                {e.is_refund ? `Refund · ${actor} received` : `${actor} paid`}
                              </span>
                              <span aria-hidden="true">·</span>
                              {participants.length > 0 ? (
                                <span
                                  role="img"
                                  aria-label={`Involved: ${participantNames}`}
                                  title={participantNames}
                                  className="inline-flex shrink-0 -space-x-1.5"
                                >
                                  {participants.slice(0, 3).map((member) => (
                                    <MemberAvatar
                                      key={member.id}
                                      member={member}
                                      className={cn(
                                        "size-4 [&_[data-slot=avatar-fallback]]:text-[8px]",
                                        participants.length > 1 && "ring-1 ring-card",
                                        allSettled && "grayscale"
                                      )}
                                    />
                                  ))}
                                </span>
                              ) : null}
                              <span className="truncate">{splitStatus}</span>
                            </>
                          )}
                        </span>
                      </span>
                      {isNote ? (
                        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">Note</span>
                      ) : (
                      <span className="shrink-0 text-right">
                        <span className={cn(
                          "block font-semibold tabular-nums",
                          allSettled ? "text-muted-foreground line-through" : e.is_refund && "text-positive"
                        )}>
                          {formatMoney(e.is_refund ? -netAmount : netAmount, e.currency)}
                        </span>
                        {allSettled ? (
                          <span className="mt-0.5 inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                            <Check className="size-3" /> {settledLabel}
                          </span>
                        ) : mySideSettled ? (
                          <span className="block text-xs tabular-nums text-muted-foreground">
                            {settledLabel}{" "}
                            <span className="line-through">
                              {myAdjustedShare === undefined
                                ? formatMoney(myShare, e.currency)
                                : formatMoney(fromCents(myAdjustedShare), trip.base_currency)}
                            </span>
                          </span>
                        ) : myMemberId && Math.abs(myNet) >= 0.005 ? (
                          <span className={cn("block text-xs tabular-nums", myNet > 0 ? "text-positive" : "text-negative")}>
                            {myNet > 0 ? (adjusted || e.is_refund ? "you are owed " : "you lent ") : e.is_refund ? "to return " : "you owe "}
                            {formatMoney(Math.abs(myNet), adjusted ? trip.base_currency : e.currency)}
                          </span>
                        ) : isForeign ? (
                          <span className="block text-xs tabular-nums text-muted-foreground">
                            {Number(e.base_amount) > 0 ? "" : "≈ "}
                            {formatMoney(netBaseTotal(e), trip.base_currency)}
                          </span>
                        ) : myMemberId && !iPaid && myShare === 0 ? (
                          <span className="block text-xs text-muted-foreground">not involved</span>
                        ) : null}
                      </span>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
