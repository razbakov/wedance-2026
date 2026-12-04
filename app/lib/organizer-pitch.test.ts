/**
 * Marketing copy on the organizer surfaces: listing stays free, the old
 * Network plan (€199/year, RAZ-106) is gone, and ticket fees point at /pricing.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

function source(path: string) {
  return readFileSync(path, 'utf8')
}

describe('organizer pitch copy', () => {
  it('drops the Network plan and the one-price claim, and links to /pricing', () => {
    const page = source('app/pages/for-organizers.vue')
    expect(page).not.toMatch(/€199/)
    expect(page).not.toMatch(/One price for all your events/)
    expect(page).not.toMatch(/NETWORK_BENEFITS/)
    expect(page).not.toMatch(/Network plan/)
    expect(page).toMatch(/to="\/pricing"/)
  })

  it('lists a festival for free and points ticket fees at /pricing', () => {
    const page = source('app/pages/festivals/index.vue')
    expect(page).toMatch(/List your event for free/)
    expect(page).not.toMatch(/Ticket it on us/)
    expect(page).toMatch(/to="\/pricing"/)
  })

  it('does not keep the old organizer line in the brand voice examples', () => {
    const brand = source('app/pages/docs/design/brand.vue')
    expect(brand).not.toMatch(/Ticket it on us/)
    expect(brand).toMatch(/List your event for free\. Ticket fees are on the pricing page\./)
  })

  it('stops the UX map from selling the removed Network plan', () => {
    const map = source('app/lib/ux-map.ts')
    expect(map).not.toMatch(/€199/)
    expect(map).not.toMatch(/One price for all/)
    expect(map).toMatch(/\/pricing/)
  })
})
