/**
 * Public ticket fees (RAZ-1103). The greater of a percentage and a minimum,
 * then capped. Free events are €0. Amounts are integer cents.
 *
 * standard: Free, Creator, Event Pass — 3% or €0.70, cap €5
 * pro: Organizer Pro, Venue & Studio — 2% or €0.50, cap €5
 */

export type FeeTier = 'standard' | 'pro'

const RATE_BPS = { standard: 300, pro: 200 } as const
const MINIMUM_CENTS = { standard: 70, pro: 50 } as const
const CAP_CENTS = 500
const PRO_MONTHLY_CENTS = 1900

export function priceToCents(euros: number): number {
  if (!Number.isFinite(euros) || euros <= 0) return 0
  return Math.round(euros * 100)
}

/** Accepts "15", "15.5" and "15,50". Anything else is a free event. */
export function parseTicketPrice(raw: string): number {
  const n = Number(String(raw).trim().replace(',', '.'))
  return priceToCents(n) / 100
}

function percentCents(priceCents: number, rateBps: number): number {
  return Math.round((priceCents * rateBps) / 10_000)
}

export function feeBreakdown(priceEuros: number, tier: FeeTier): {
  percentCents: number
  minimumCents: number
  chargedCents: number
} {
  const priceCents = priceToCents(priceEuros)
  const minimumCents = MINIMUM_CENTS[tier]
  const percent = percentCents(priceCents, RATE_BPS[tier])
  const chargedCents = priceCents === 0 ? 0 : Math.min(CAP_CENTS, Math.max(minimumCents, percent))
  return { percentCents: percent, minimumCents, chargedCents }
}

export function ticketFeeCents(priceEuros: number, tier: FeeTier): number {
  return feeBreakdown(priceEuros, tier).chargedCents
}

export function feeQuote(priceEuros: number): {
  free: boolean
  standardCents: number
  proCents: number
  savedCents: number
  breakEven: { tickets: number, salesCents: number } | null
} {
  const priceCents = priceToCents(priceEuros)
  const free = priceCents === 0
  const standardCents = ticketFeeCents(priceEuros, 'standard')
  const proCents = ticketFeeCents(priceEuros, 'pro')
  const savedCents = standardCents - proCents
  const breakEven = !free && savedCents > 0
    ? {
        tickets: PRO_MONTHLY_CENTS / savedCents,
        salesCents: Math.round((PRO_MONTHLY_CENTS / savedCents) * priceCents),
      }
    : null
  return { free, standardCents, proCents, savedCents, breakEven }
}

export function formatEuro(cents: number): string {
  const negative = cents < 0
  const abs = Math.abs(Math.round(cents))
  const whole = Math.trunc(abs / 100)
  const frac = String(abs % 100).padStart(2, '0')
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}€${grouped}.${frac}`
}
