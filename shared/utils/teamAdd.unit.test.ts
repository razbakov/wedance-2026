import { describe, expect, it } from 'vitest'
import { teamAddBlockedMessage, teamAddDecision } from './teamAdd'

describe('one team field decides add or invite', () => {
  it('offers Add to team when that person already has an account', () => {
    const decision = teamAddDecision('alex@wedance.vip', { state: 'found', already: false })
    expect(decision).toMatchObject({ label: 'Add to team', enabled: true, submit: 'add', message: null })
  })

  it('offers Send invite when a full email has no account', () => {
    const decision = teamAddDecision('new@wedance.vip', { state: 'missing' })
    expect(decision).toMatchObject({ label: 'Send invite', enabled: true, submit: 'invite', message: null })
  })

  it('waits while a handle is still being typed, and says so only on submit', () => {
    const decision = teamAddDecision('ale', { state: 'missing' })
    expect(decision).toMatchObject({ label: 'Add to team', enabled: false, submit: 'blocked', message: null })
    expect(teamAddBlockedMessage('ale', { state: 'missing' })).toMatch(/email/)
  })

  it('does not offer either action for someone already on the team', () => {
    const decision = teamAddDecision('@alex', { state: 'found', already: true })
    expect(decision.enabled).toBe(false)
    expect(decision.submit).toBe('blocked')
    expect(decision.message).toMatch(/Already on the team/)
  })

  it('asks for an email when the page they typed has no account', () => {
    const decision = teamAddDecision('unclaimed-artist', { state: 'unclaimed', page: 'unclaimed-artist' })
    expect(decision.enabled).toBe(false)
    expect(decision.message).toMatch(/unclaimed-artist/)
    expect(decision.message).toMatch(/email/)
  })

  it('keeps the button quiet until the lookup finishes', () => {
    expect(teamAddDecision('new@wedance.vip', { state: 'loading' })).toMatchObject({
      label: 'Send invite', enabled: false, submit: 'blocked', message: null,
    })
    expect(teamAddDecision('@alex', { state: 'loading' }).label).toBe('Add to team')
    expect(teamAddBlockedMessage('', { state: 'idle' })).toMatch(/email or @handle/i)
  })
})
