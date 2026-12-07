import { describe, expect, it } from 'vitest'
import type { CityOption } from '#shared/utils/citySearch'
import { profileCityTab } from './profileCityTab'

const opt = (name: string, extra: Partial<CityOption> = {}): CityOption =>
  ({ name, slug: name.toLowerCase().replace(/\s+/g, '-'), country: null, altNames: [], communities: 1, ...extra })

const cities = [
  opt('Munich', { altNames: ['München', 'Múnich'] }),
  opt('Springfield', { slug: 'springfield-il' }),
  opt('Springfield', { slug: 'springfield-mo' }),
]

describe('profileCityTab', () => {
  it('opens the profile city once that city is one real page', () => {
    expect(profileCityTab('München', cities, true)).toEqual({ to: '/cities/munich', label: 'Munich' })
  })

  it('stays the directory until the city list is ready, or when the city is missing or ambiguous', () => {
    const directory = { to: '/cities', label: 'Cities' }
    expect(profileCityTab('Munich', cities, false)).toEqual(directory)
    expect(profileCityTab(null, cities, true)).toEqual(directory)
    expect(profileCityTab('   ', cities, true)).toEqual(directory)
    expect(profileCityTab('Nowhere', cities, true)).toEqual(directory)
    expect(profileCityTab('Springfield', cities, true)).toEqual(directory)
  })
})