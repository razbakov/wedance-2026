import { describe, expect, it } from 'vitest'
import { buildBugIssue, redactBugReport, SUPPORT_PROJECT_ID } from './bugReport'
import { appRouter } from '../trpc'

const raw = {
  message: 'update_event rejected a co-organizer I passed as a handle.',
  tool: 'update_event',
  error: 'co_organizers.0: Invalid input; also wrote to ada@example.com and +49 151 23456789',
  arguments: {
    event_id: '11111111-1111-4111-8111-111111111111',
    co_organizers: ['@ada'],
    email: 'ada@example.com',
    password: 'hunter2',
    confirm_token: 'secret-token',
    note: 'ping ada@example.com and Bearer aaa.bbb.cccccccccccccccc',
    phone: '+49 151 23456789',
  },
  contactEmail: 'alex@example.com',
}

describe('redactBugReport', () => {
  it('drops secrets and contact details from the captured arguments and the error', () => {
    const r = redactBugReport(raw)
    const args = r.arguments as Record<string, unknown>
    expect(args.event_id).toBe(raw.arguments.event_id)
    expect(args.co_organizers).toEqual(['@ada'])
    expect(args.email).toBe('[redacted]')
    expect(args.password).toBe('[redacted]')
    expect(args.confirm_token).toBe('[redacted]')
    expect(args.phone).toBe('[redacted]')
    expect(JSON.stringify(args.note)).not.toMatch(/ada@example\.com|Bearer/)
    expect(r.error).not.toMatch(/ada@example\.com|\+49/)
    expect(r.error).toContain('co_organizers.0: Invalid input')
    expect(r.contactEmail).toBe('alex@example.com')
    expect(r.message).toContain('co-organizer')
  })

  it('leaves the reply address out when the reporter did not give one', () => {
    expect(redactBugReport({ ...raw, contactEmail: null }).contactEmail).toBeNull()
  })

  it('keeps the reply address on a second report (the email scan does not get stuck)', () => {
    redactBugReport(raw)
    expect(redactBugReport(raw).contactEmail).toBe('alex@example.com')
  })
})

describe('buildBugIssue', () => {
  it('files a short bug title and the tool, error and redacted arguments', () => {
    const issue = buildBugIssue({ ...redactBugReport(raw), reporter: 'alex', clientApp: 'cursor' })
    expect(issue.title.startsWith('🐞 ')).toBe(true)
    expect(issue.title.length).toBeLessThan(120)
    expect(issue.description).toContain('update_event')
    expect(issue.description).toContain('co_organizers.0: Invalid input')
    expect(issue.description).toContain('@alex')
    expect(issue.description).toContain('alex@example.com')
    expect(issue.description).toContain('cursor')
    expect(issue.description).not.toMatch(/hunter2|secret-token|ada@example\.com/)
    expect(issue.projectId).toBe('ff24241d-28fe-4f2e-92c2-b220340dbe18')
  })

  it('does not invent a reply address', () => {
    const issue = buildBugIssue({ ...redactBugReport({ ...raw, contactEmail: null }), reporter: null, clientApp: null })
    expect(issue.description).not.toMatch(/example\.com/)
    expect(issue.description).toContain('report_bug')
  })
})


describe('feedback.reportBug', () => {
  const input = {
    message: 'update_event rejected a co-organizer I passed as a handle.',
    tool: 'update_event',
    error: 'co_organizers.0: Invalid input',
    arguments: { password: 'hunter2', email: 'ada@example.com', event_id: '11111111-1111-4111-8111-111111111111' },
    contactEmail: 'alex@example.com',
    clientApp: 'cursor',
  }
  const caller = () => appRouter.createCaller({
    db: { select: () => ({ from: () => ({ where: async () => [{ username: 'alex' }] }) }) },
    dancerId: 'd1', isAdmin: false, scopes: ['me:read'], grantedProfileIds: [],
  } as any)

  it('does not call Linear when it is not configured', async () => {
    const prev = process.env.LINEAR_API_KEY
    delete process.env.LINEAR_API_KEY
    const original = globalThis.fetch
    const calls: string[] = []
    globalThis.fetch = (async (url: unknown) => { calls.push(String(url)); throw new Error('network') }) as typeof fetch
    try {
      await expect(caller().feedback.reportBug(input)).rejects.toThrow(/hello@wedance\.vip/)
      expect(calls).toEqual([])
    } finally {
      globalThis.fetch = original
      if (prev === undefined) delete process.env.LINEAR_API_KEY
      else process.env.LINEAR_API_KEY = prev
    }
  })

  it('files a redacted issue into the WeDance Support project', async () => {
    const prev = process.env.LINEAR_API_KEY
    process.env.LINEAR_API_KEY = 'test-key'
    const original = globalThis.fetch
    const sent: { query: string; variables: any }[] = []
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      sent.push(body)
      const q = body.query as string
      if (q.includes('issueCreate')) {
        return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { identifier: 'RAZ-9' } } } }))
      }
      if (q.includes('labels')) return new Response(JSON.stringify({ data: { team: { labels: { nodes: [{ id: 'lab' }] } } } }))
      return new Response(JSON.stringify({ data: { team: { states: { nodes: [{ id: 'st', type: 'triage' }] } } } }))
    }) as typeof fetch
    try {
      const result = await caller().feedback.reportBug(input)
      expect(result).toEqual({ ok: true, reference: 'RAZ-9' })
      const created = sent.find(s => s.query.includes('issueCreate'))!
      expect(created.variables.i.projectId).toBe(SUPPORT_PROJECT_ID)
      expect(created.variables.i.title.startsWith('🐞 ')).toBe(true)
      expect(created.variables.i.description).toContain('@alex')
      expect(created.variables.i.description).toContain('alex@example.com')
      expect(created.variables.i.description).not.toMatch(/hunter2|ada@example\.com/)
    } finally {
      globalThis.fetch = original
      if (prev === undefined) delete process.env.LINEAR_API_KEY
      else process.env.LINEAR_API_KEY = prev
    }
  })
})
