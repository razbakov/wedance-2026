/**
 * One field on the team page: an email or @handle. The button is "Add to team"
 * when that person already has an account, and "Send invite" when a full email
 * does not. A half-typed handle waits, so the label does not jump while they type.
 */

export type TeamLookup =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'found'; already: boolean }
  | { state: 'missing' }
  | { state: 'unclaimed'; page: string }

export type TeamAddDecision = {
  label: 'Add to team' | 'Send invite'
  enabled: boolean
  message: string | null
  submit: 'add' | 'invite' | 'blocked'
}

/** A finished address, not a handle and not a prefix like "a@b". */
export function isTeamEmail(who: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(who.trim())
}

export function teamAddDecision(who: string, lookup: TeamLookup): TeamAddDecision {
  const q = who.trim()
  if (!q || lookup.state === 'idle' || lookup.state === 'loading') {
    return {
      label: isTeamEmail(q) ? 'Send invite' : 'Add to team',
      enabled: false,
      message: null,
      submit: 'blocked',
    }
  }
  if (lookup.state === 'found') {
    if (lookup.already) {
      return { label: 'Add to team', enabled: false, message: 'Already on the team.', submit: 'blocked' }
    }
    return { label: 'Add to team', enabled: true, message: null, submit: 'add' }
  }
  if (lookup.state === 'unclaimed') {
    return {
      label: 'Add to team',
      enabled: false,
      message: `@${lookup.page} has no account yet. Enter their email to send an invite.`,
      submit: 'blocked',
    }
  }
  if (isTeamEmail(q)) {
    return { label: 'Send invite', enabled: true, message: null, submit: 'invite' }
  }
  // Still a handle, and nobody matched. The field explains that an email is needed.
  return { label: 'Add to team', enabled: false, message: null, submit: 'blocked' }
}

/** Why a click did nothing. Null while they are still typing or the lookup is in flight. */
export function teamAddBlockedMessage(who: string, lookup: TeamLookup): string | null {
  const decision = teamAddDecision(who, lookup)
  if (decision.submit !== 'blocked') return null
  if (decision.message) return decision.message
  if (!who.trim()) return 'Enter an email or @handle.'
  if (lookup.state === 'idle' || lookup.state === 'loading') return null
  return 'No one with that @handle. Enter their email to send an invite.'
}
