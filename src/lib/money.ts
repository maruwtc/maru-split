export const CURRENCIES = [
  "HKD", "CNY", "USD", "EUR", "GBP", "JPY", "KRW", "TWD", "SGD", "MYR",
  "THB", "VND", "PHP", "IDR", "AUD", "NZD", "CAD", "CHF", "MOP", "INR",
] as const

const ZERO_DECIMAL = new Set(["JPY", "KRW", "VND", "IDR"])

export const toCents = (n: number) => Math.round(n * 100)
export const fromCents = (c: number) => c / 100

export function formatMoney(amount: number, currency: string, opts?: { signed?: boolean }) {
  const digits = ZERO_DECIMAL.has(currency) ? 0 : 2
  const s = new Intl.NumberFormat("en", {
    style: "currency",
    currency,
    currencyDisplay: "symbol",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Math.abs(amount))
  if (opts?.signed && Math.abs(amount) >= 0.005) return (amount > 0 ? "+" : "−") + s
  return amount < 0 && !opts?.signed ? "−" + s : s
}

interface ExpenseAmounts {
  amount: number | string
  fx_rate: number | string
  base_amount?: number | string | null
  refund_amount?: number | string
  is_refund?: boolean
}

/** The original charge in the trip currency. */
export function baseTotal(e: ExpenseAmounts) {
  const b = Number(e.base_amount)
  return b > 0 ? b : Number(e.amount) * Number(e.fx_rate)
}

export function refundRatio(e: Pick<ExpenseAmounts, "amount" | "refund_amount">) {
  return Number(e.amount) > 0 ? Number(e.refund_amount ?? 0) / Number(e.amount) : 0
}

export function netBaseCents(totalCents: number, ratio: number) {
  return totalCents - Math.round(totalCents * ratio)
}

export function netBaseTotal(e: ExpenseAmounts) {
  const ratio = refundRatio(e)
  const total = baseTotal(e)
  if (e.is_refund) return -fromCents(toCents(total))
  return ratio > 0 ? fromCents(netBaseCents(toCents(total), ratio)) : total
}

/** Rate to convert 1 unit of `currency` into the trip's base currency. */
export function rateFor(currency: string, base: string, rates: Record<string, number>) {
  if (currency === base) return 1
  return Number(rates[currency]) || 1
}
