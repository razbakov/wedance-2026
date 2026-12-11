import { describe, expect, it } from 'vitest'
import { listingDateError, listingTitle, placesMatch, planListing, type ListedNight } from './listEvent'

const night = (over: Partial<ListedNight> = {}): ListedNight => ({
  id: 'e1',
  name: 'Cumbinacion',
  date: '2026-11-21',
  startTime: '20:00',
  organizerUsername: 'cumbinacion',
  organizerName: 'Cumbinacion (Live Band)',
  venueUsername: 'la-casita',
  venueName: 'La Casita Latin Club',
  ...over,
})

const query = {
  date: '2026-11-21',
  startTime: '20:00',
  organizer: 'Cumbinacion (Live Band)',
  venue: 'La Casita Latin Club',
}

describe('placesMatch', () => {
  it('matches a shorter venue name inside the page name', () => {
    expect(placesMatch('La Casita', 'La Casita Latin Club')).toBe(true)
  })

  it('does not match unrelated names', () => {
    expect(placesMatch('Cumbinacion', 'La Casita Latin Club')).toBe(false)
  })

  it('matches ignoring case and extra punctuation', () => {
    expect(placesMatch('la casita latin club', 'La Casita Latin Club')).toBe(true)
  })
})

describe('listingTitle', () => {
  it('uses the name when one was given', () => {
    expect(listingTitle({ name: '  Cumbinacion live  ', organizer: 'Someone' })).toBe('Cumbinacion live')
  })

  it('falls back to the organiser', () => {
    expect(listingTitle({ organizer: ' @Cumbinacion (Live Band) ' })).toBe('Cumbinacion (Live Band)')
  })
})

describe('planListing', () => {
  it('says the night is already listed when organiser and venue match', () => {
    const r = planListing(query, [night()])
    expect(r).toEqual({ status: 'already', event: night() })
  })

  it('treats doors a couple of hours off as the same night', () => {
    expect(planListing({ ...query, startTime: '21:30' }, [night()]).status).toBe('already')
  })

  it('asks when only the venue is the same', () => {
    const r = planListing({ ...query, organizer: 'Someone Else' }, [night()])
    expect(r.status).toBe('possible')
    if (r.status === 'possible') expect(r.events.map(e => e.id)).toEqual(['e1'])
  })

  it('lists a different event at that venue when the person says so', () => {
    expect(planListing({ ...query, organizer: 'Someone Else', listAnyway: true }, [night()]).status).toBe('ready')
  })

  it('still refuses an exact match when they insist', () => {
    expect(planListing({ ...query, listAnyway: true }, [night()]).status).toBe('already')
  })

  it('is ready when nothing that night matches', () => {
    expect(planListing(query, []).status).toBe('ready')
  })

  it('matches a handle the person typed against the page', () => {
    expect(planListing({ ...query, organizer: '@cumbinacion', venue: '@la-casita' }, [night()]).status).toBe('already')
  })

  it('matches a page already resolved from the name', () => {
    expect(planListing({
      ...query,
      organizer: 'The live band',
      venue: 'That club',
      organizerUsername: 'cumbinacion',
      venueUsername: 'la-casita',
    }, [night()]).status).toBe('already')
  })

  it('treats a matinee and an evening as different nights at the same place', () => {
    expect(planListing({ ...query, startTime: '12:00' }, [night({ startTime: '20:00' })]).status).toBe('possible')
  })
})

describe('listingDateError', () => {
  const now = new Date('2026-11-21T15:00:00Z')

  it('accepts tonight and a night two weeks back', () => {
    expect(listingDateError('2026-11-21', now)).toBeNull()
    expect(listingDateError('2026-11-07', now)).toBeNull()
  })

  it('refuses a night that is long over', () => {
    expect(listingDateError('2026-10-01', now)).toMatch(/over/)
  })

  it('refuses a date more than a year ahead', () => {
    expect(listingDateError('2028-01-01', now)).toMatch(/year/)
  })
})
