import { describe, expect, it } from 'vitest'
import { feeBreakdown, feeQuote, formatEuro, ticketFeeCents } from './ticketFee'

describe('ticket fee', () => {
  it('charges nothing on a free event', () => {
    expect(ticketFeeCents(0, 'standard')).toBe(0)
    expect(ticketFeeCents(0, 'pro')).toBe(0)
    expect(feeQuote(0)).toMatchObject({ free: true, standardCents: 0, proCents: 0, savedCents: 0, breakEven: null })
    expect(feeQuote(-5).free).toBe(true)
    expect(feeQuote(Number.NaN).free).toBe(true)
  })

  it('uses the minimum on a €15 ticket and covers Pro at €1,425', () => {
    expect(feeBreakdown(15, 'standard')).toEqual({ percentCents: 45, minimumCents: 70, chargedCents: 70 })
    expect(feeBreakdown(15, 'pro')).toEqual({ percentCents: 30, minimumCents: 50, chargedCents: 50 })
    const quote = feeQuote(15)
    expect(quote.savedCents).toBe(20)
    expect(quote.breakEven).toEqual({ tickets: 95, salesCents: 142_500 })
  })

  it('uses the percentage on a €30 ticket and covers Pro at €1,900', () => {
    expect(feeBreakdown(30, 'standard').chargedCents).toBe(90)
    expect(feeBreakdown(30, 'pro').chargedCents).toBe(60)
    const quote = feeQuote(30)
    expect(quote.savedCents).toBe(30)
    expect(quote.breakEven?.salesCents).toBe(190_000)
    expect(quote.breakEven?.tickets).toBeCloseTo(1900 / 30, 5)
  })

  it('caps both rates at €5, and the Pro rate stops saving from €250', () => {
    expect(ticketFeeCents(166.67, 'standard')).toBe(500)
    expect(ticketFeeCents(200, 'standard')).toBe(500)
    expect(ticketFeeCents(200, 'pro')).toBe(400)
    expect(feeQuote(200).savedCents).toBe(100)
    expect(feeQuote(200).breakEven).toEqual({ tickets: 19, salesCents: 380_000 })
    expect(ticketFeeCents(250, 'standard')).toBe(500)
    expect(ticketFeeCents(250, 'pro')).toBe(500)
    expect(feeQuote(250).breakEven).toBeNull()
  })

  it('formats cents as euros', () => {
    expect(formatEuro(0)).toBe('€0.00')
    expect(formatEuro(70)).toBe('€0.70')
    expect(formatEuro(190_000)).toBe('€1,900.00')
    expect(formatEuro(142_500)).toBe('€1,425.00')
  })
})
