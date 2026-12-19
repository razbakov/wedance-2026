import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { planPriceLine, pricesIncludeVat, pricingActions, pricingCopy, withVat } from './pricing'

const ROOT = process.cwd()

describe('pricing copy', () => {
  it('keeps the VAT note in one string', () => {
    expect(pricesIncludeVat).toBe('All prices incl. 19% VAT.')
    const src = readFileSync(join(ROOT, 'shared/i18n/en/pricing.ts'), 'utf8')
    const withoutNote = src.replace(pricesIncludeVat, '')
    expect(withoutNote).not.toMatch(/19\s*%/)
    expect(withVat('Yearly billing is two months free.')).toBe(
      'Yearly billing is two months free. All prices incl. 19% VAT.',
    )

    const page = readFileSync(join(ROOT, 'app/pages/pricing.vue'), 'utf8')
    expect(page).not.toMatch(/19\s*%/)
    expect(page).not.toMatch(/€\d/)
    expect(page).toContain('pricesIncludeVat')
  })

  it('shows the approved prices', () => {
    expect(planPriceLine('free', 'monthly')).toBe('€0')
    expect(planPriceLine('free', 'yearly')).toBe('€0')
    expect(planPriceLine('pro', 'monthly')).toBe('€19 a month')
    expect(planPriceLine('pro', 'yearly')).toBe('€190 a year (2 months free)')
    expect(planPriceLine('venue', 'monthly')).toBe('€39 a month')
    expect(planPriceLine('venue', 'yearly')).toBe('€390 a year (2 months free)')
    expect(planPriceLine('creator', 'monthly')).toBe('€9 a month')
    expect(planPriceLine('creator', 'yearly')).toBe('€90 a year (2 months free)')
    expect(pricingCopy.eventPass.price).toBe('€9, one time')
    expect(pricingCopy.founding.price).toBe('€9 a month')
    expect(pricingCopy.founding.seats).toBe(50)
    expect(pricingCopy.founding.months).toBe(12)
  })

  it('does not sell a paid plan through checkout', () => {
    expect(pricingActions.free).toEqual({
      kind: 'start-free',
      label: 'Start free, no card needed',
      href: '/business/events/new',
    })
    for (const id of ['pro', 'venue', 'creator', 'event-pass', 'founding'] as const) {
      const action = pricingActions[id]
      expect(action.kind).toBe('waitlist')
      expect(action.status).toBe('Coming soon')
      expect(action.label).toBe('Join the waitlist')
      expect(action.href.startsWith('mailto:hello@wedance.vip?')).toBe(true)
      expect(action.href.toLowerCase()).not.toMatch(/stripe|checkout|buy/)
    }
  })

  it('keeps flyer credits capped and unlimited only for events', () => {
    const pro = pricingCopy.plans.pro.bullets.join('\n')
    expect(pro).toContain('60 AI flyer credits a month, practically unlimited for most organizers.')
    expect(pro).toContain('Unlimited events')
    expect(pricingCopy.plans.creator.bullets[0]).toContain('20 AI flyer credits a month')
    expect(pricingCopy.plans.free.bullets.join('\n')).toContain('5 AI flyers a month')
    expect(pricingCopy.plans.free.bullets.join('\n')).toContain('3 upcoming published events')

    const blob = JSON.stringify(pricingCopy)
      .replaceAll('practically unlimited for most organizers', '')
      .replaceAll('Unlimited events', '')
    expect(blob.toLowerCase()).not.toContain('unlimited')
    expect(blob).not.toContain('Pro features')
    expect(pricingCopy.eventPass.body).toContain('organizer tools you need to publish and promote it')
    expect(pricingCopy.eventPass.body).toContain('3% or €0.70, whichever is higher, capped at €5')
  })

  it('states both ticket fees and the founding offer', () => {
    expect(pricingCopy.ticketing.rates.join(' ')).toContain('3% or €0.70, whichever is higher, capped at €5 per ticket')
    expect(pricingCopy.ticketing.rates.join(' ')).toContain('2% or €0.50, whichever is higher, capped at €5 per ticket')
    expect(pricingCopy.ticketing.qualification).toContain('about €1,900 in monthly ticket sales')
    expect(pricingCopy.founding.body).toContain('first 50 organizers who start Pro')
    expect(pricingCopy.founding.body).toContain('There is no deadline.')
    expect(pricingCopy.founding.body).toContain('€9 a month for the first 12 months')
    expect(pricingCopy.founding.body).toContain('regular €19 a month')
    expect(pricingCopy.founding.body).toContain('This offer is monthly only.')
    const copy = JSON.stringify(pricingCopy)
    expect(copy).not.toContain('[TBD')
    expect(copy).not.toContain('before paid plans launch')
    expect(copy).not.toContain('paid plans launch')
  })
})
