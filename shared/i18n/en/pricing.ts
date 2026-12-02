/**
 * English copy for the public pricing page (RAZ-1103).
 * The site has no i18n runtime; this module is the catalogue the page reads.
 * The VAT sentence is one string — change `pricesIncludeVat` and every note follows.
 */
import { feeBreakdown, feeQuote, formatEuro, parseTicketPrice, priceToCents } from '../../utils/ticketFee'

export const pricesIncludeVat = 'All prices incl. 19% VAT.'

export function withVat(sentence: string): string {
  return `${sentence} ${pricesIncludeVat}`
}

export type RoleId = 'organizer' | 'venue' | 'artist'
export type PlanId = 'free' | 'pro' | 'venue' | 'creator'
export type BillingPeriod = 'monthly' | 'yearly'
export type ExampleRowKey = 'percent' | 'minimum' | 'charged'

const PRICE_LINES: Record<PlanId, Record<BillingPeriod, string>> = {
  free: { monthly: '€0', yearly: '€0' },
  pro: { monthly: '€19 a month', yearly: '€190 a year (2 months free)' },
  venue: { monthly: '€39 a month', yearly: '€390 a year (2 months free)' },
  creator: { monthly: '€9 a month', yearly: '€90 a year (2 months free)' },
}

export function planPriceLine(plan: PlanId, billing: BillingPeriod): string {
  return PRICE_LINES[plan][billing]
}

function waitlist(subject: string): string {
  return `mailto:hello@wedance.vip?subject=${encodeURIComponent(subject)}`
}

export const pricingActions = {
  free: {
    kind: 'start-free' as const,
    label: 'Start free, no card needed',
    href: '/business/events/new' as const,
  },
  pro: {
    kind: 'waitlist' as const,
    status: 'Coming soon' as const,
    label: 'Join the waitlist' as const,
    href: waitlist('Organizer Pro waitlist'),
  },
  venue: {
    kind: 'waitlist' as const,
    status: 'Coming soon' as const,
    label: 'Join the waitlist' as const,
    href: waitlist('Venue and Studio waitlist'),
  },
  creator: {
    kind: 'waitlist' as const,
    status: 'Coming soon' as const,
    label: 'Join the waitlist' as const,
    href: waitlist('Creator waitlist'),
  },
  'event-pass': {
    kind: 'waitlist' as const,
    status: 'Coming soon' as const,
    label: 'Join the waitlist' as const,
    href: waitlist('Event Pass waitlist'),
  },
  founding: {
    kind: 'waitlist' as const,
    status: 'Coming soon' as const,
    label: 'Join the waitlist' as const,
    href: waitlist('Founding organizers waitlist'),
  },
}

export const planOrder = ['free', 'pro', 'venue', 'creator'] as const

const exampleRows = (of: string) => [
  { key: 'percent' as const, label: `3% / 2% of ${of}` },
  { key: 'minimum' as const, label: 'Minimum fee' },
  { key: 'charged' as const, label: 'Fee charged (the greater, under the cap)' },
]

export const pricingCopy = {
  meta: {
    title: 'WeDance — Pricing',
    description: 'Upgrade when your events grow. Free, Organizer Pro, Venue & Studio, Creator and Event Pass.',
  },
  hero: {
    eyebrow: 'Pricing',
    headline: 'Tell your dance story for free.',
    subhead: 'Upgrade when your events grow. A page, the city calendar, 5 AI flyers a month, and 3 upcoming events. No card needed.',
  },
  billing: {
    label: 'Billing',
    monthly: 'Monthly',
    yearly: 'Yearly',
    monthlyNote: 'Switch to yearly for two months free.',
    yearlyNote: 'Yearly billing is two months free: Organizer Pro €190, Venue & Studio €390, Creator €90.',
  },
  whoLabel: 'Who it’s for',
  roles: [
    {
      id: 'organizer' as const,
      label: 'Organizer',
      note: 'Plans that fit organizers are highlighted below. Organizer Pro is marked most popular.',
      highlights: ['pro'] as PlanId[],
    },
    {
      id: 'venue' as const,
      label: 'Venue & Studio',
      note: 'Plans that fit venues, studios and schools are highlighted below.',
      highlights: ['venue'] as PlanId[],
    },
    {
      id: 'artist' as const,
      label: 'Artist & Teacher',
      note: 'Plans that fit teachers, DJs and artists are highlighted below.',
      highlights: ['creator'] as PlanId[],
    },
  ],
  plans: {
    free: {
      name: 'Free',
      badge: { label: 'No card needed' },
      who: 'Everyone.',
      bullets: [
        'Your profile and a site on a WeDance subdomain',
        'Listing in discovery and the calendar',
        '5 AI flyers a month (unused credits don’t roll over)',
        'Event listing and RSVPs',
        'Attendee counts and guest list view',
        '3 upcoming published events',
      ],
    },
    pro: {
      name: 'Organizer Pro',
      badge: { label: 'Most popular' },
      who: 'Organizers and promoters.',
      bullets: [
        '60 AI flyer credits a month, practically unlimited for most organizers. Unused credits don’t roll over.',
        'Branded templates',
        'Promotion tools',
        'Lower ticket fee: 2% or €0.50, whichever is higher, capped at €5',
        'Unlimited events',
      ],
    },
    venue: {
      name: 'Venue & Studio',
      badge: { label: 'Recommended', whenRole: 'venue' as const },
      support: 'For venues, studios and schools.',
      trial: '30-day free trial. A card is required. Cancel anytime.',
      who: 'Venues, studios and schools.',
      bullets: [
        'Multiple organizers',
        'Class schedules',
        'Own branding',
        'Ticket fee: 2% or €0.50, whichever is higher, capped at €5 — the same rate as Organizer Pro',
      ],
    },
    creator: {
      name: 'Creator',
      badge: { label: 'Recommended', whenRole: 'artist' as const },
      support: 'For teachers, DJs and artists.',
      who: 'Teachers, DJs and artists.',
      bullets: [
        '20 AI flyer credits a month (unused credits don’t roll over)',
        'Ticket fee: 3% or €0.70, whichever is higher, capped at €5',
      ],
    },
  },
  eventPass: {
    name: 'Event Pass',
    price: '€9, one time',
    who: 'For a single event.',
    headline: 'Just one event? Event Pass €9, one time',
    body: 'One event, €9, with the organizer tools you need to publish and promote it. Paid tickets use the standard fee: 3% or €0.70, whichever is higher, capped at €5. The lower Pro ticket fee comes with a monthly or yearly Organizer Pro plan.',
  },
  ticketing: {
    heading: 'Ticketing',
    free: 'Free events cost nothing.',
    onPaid: 'On paid tickets:',
    rates: [
      'Free organizers, Creator, and Event Pass pay 3% or €0.70, whichever is higher, capped at €5 per ticket.',
      'Organizer Pro and Venue & Studio pay 2% or €0.50, whichever is higher, capped at €5 per ticket.',
    ],
    qualification: 'On tickets between €25 and €166.67, the lower Pro fee covers the €19 monthly Organizer Pro plan at about €1,900 in monthly ticket sales. On cheaper tickets the minimum fees apply, so the euro amount changes — see the examples.',
    how: 'The standard fee is the greater of €0.70 and 3% of the ticket price, then capped at €5. The Organizer Pro and Venue & Studio fee is the greater of €0.50 and 2%, then capped at €5.',
    examplesNote: 'Amounts in euros, rounded to the cent. The Free column is also the fee for Creator and Event Pass. The Organizer Pro column is also the fee for Venue & Studio.',
    columns: ['Free, Creator, Event Pass', 'Organizer Pro, Venue & Studio'],
    savedLabel: 'Saved with the Pro rate',
    perTicket: 'per ticket',
    examples: [
      {
        id: 'a',
        title: 'Example A — a €15 ticket',
        note: 'The brief’s example; minimum fees apply.',
        price: 15,
        rows: exampleRows('€15'),
        cover: 'To cover €19 Organizer Pro: €19 ÷ €0.20 = 95 tickets, or €1,425 in ticket sales.',
      },
      {
        id: 'b',
        title: 'Example B — a €30 ticket',
        note: 'The mockup calculator’s default; both fees are a straight percentage.',
        price: 30,
        rows: exampleRows('€30'),
        cover: 'To cover €19 Organizer Pro: €19 ÷ €0.30 ≈ 63.33 tickets. That is €1,900 in ticket sales exactly.',
      },
    ],
  },
  calculator: {
    input: 'Ticket price in euros',
    priceLabel: 'Ticket price',
    freeEvent: 'Free event',
    standardFee: 'Fee on Free, Creator and Event Pass',
    proFee: 'Fee on Organizer Pro and Venue & Studio',
    saved: 'Saved with the Pro rate',
    perTicket: 'per ticket',
    freeEvents: 'Free events cost nothing',
    breakEven: 'Break-even',
    about: 'About',
    sales: 'in monthly ticket sales',
    noSaving: 'The Pro rate does not lower the fee at this price.',
  },
  founding: {
    headline: 'Founding organizers',
    body: 'The first 50 organizers who start an Organizer Pro subscription before paid plans launch get Organizer Pro at €9 a month for the first 12 months. After that, the price becomes the regular €19 a month. This offer is monthly only.',
    price: '€9 a month',
    seats: 50,
    months: 12,
    fine: [
      'For the first 50 organizers only.',
      'You count as signed up once you start an Organizer Pro subscription before paid plans launch.',
      'Organizer Pro at €9 a month for the first 12 months. There is no founding yearly price.',
      'After month 12, the price moves to the regular €19 a month.',
      pricesIncludeVat,
    ],
  },
  trustHeading: 'Good to know',
  trust: [
    {
      title: 'Cancel anytime',
      body: 'You can cancel a monthly plan anytime. It stays active until the end of the period you already paid for, with no refund for unused days. Yearly plans can be refunded within 14 days. The free plan stays available.',
    },
    {
      title: 'Prices include VAT',
      body: `${pricesIncludeVat} B2B invoices show the net amount.`,
    },
    {
      title: 'No card for Free',
      body: 'Start free without a card. A card is only needed if you upgrade, start a Venue & Studio trial, buy Event Pass, or take the founding offer.',
    },
  ],
  faqHeading: 'Questions',
  faq: [
    {
      q: 'Can I use WeDance for free?',
      a: 'Yes. Your profile and site, listing in discovery, the calendar, 5 AI flyers a month, and 3 upcoming published events stay free. No card is needed. Unused flyer credits don’t roll over.',
    },
    {
      q: 'When would I upgrade?',
      a: 'When you want more than 5 flyers a month, more than 3 upcoming events, branded templates, promotion tools, a lower ticket fee, or a venue and studio workspace.',
    },
    {
      q: 'How does the ticket fee work?',
      a: 'Free events cost nothing. Free organizers, Creator and Event Pass pay 3% or €0.70, whichever is higher, capped at €5. Organizer Pro and Venue & Studio pay 2% or €0.50, capped at €5. On a typical €30 ticket that is €0.90 at the standard rate and €0.60 at the Pro rate.',
    },
    {
      q: 'What if I only have one event?',
      a: 'Event Pass is €9, one time, for a single event. Paid tickets use the standard fee: 3% or €0.70, capped at €5. The lower Pro ticket fee comes with a monthly or yearly Organizer Pro plan.',
    },
    {
      q: 'What’s the founding organizer offer?',
      a: 'The first 50 organizers who start an Organizer Pro subscription before paid plans launch get Organizer Pro at €9 a month for the first 12 months. After month 12, the price becomes the regular €19 a month. There is no founding yearly price.',
    },
    {
      q: 'Can I cancel anytime?',
      a: 'Yes. You can cancel a monthly plan anytime. It stays active until the end of the period you already paid for, with no refund for unused days. Yearly plans can be refunded within 14 days. You can keep using the free plan after you cancel.',
    },
    {
      q: 'Do prices include VAT?',
      a: `Yes. ${pricesIncludeVat} B2B invoices show the net amount.`,
    },
    {
      q: 'Do I need a card to start?',
      a: 'No. Free starts without a card. A card is needed if you upgrade, start a Venue & Studio trial, buy Event Pass, or take the founding offer.',
    },
    {
      q: 'What happens if I don’t use all my flyer credits?',
      a: 'Flyer credits reset every month and don’t roll over. That applies to Free (5 a month), Organizer Pro (60 a month) and Creator (20 a month). If you hit the cap, you wait until next month. Top-up packs will come later.',
    },
    {
      q: 'What’s the difference between monthly and yearly billing?',
      a: 'Yearly billing is two months free. Organizer Pro is €190 a year instead of €19 a month, Venue & Studio is €390 a year instead of €39 a month, and Creator is €90 a year instead of €9 a month. Yearly plans can be refunded within 14 days.',
    },
  ],
}

export function planBadge(planId: PlanId, role: RoleId): string | null {
  const badge = pricingCopy.plans[planId].badge
  if ('whenRole' in badge && badge.whenRole !== role) return null
  return badge.label
}

export function planSupport(planId: PlanId, role: RoleId): string | null {
  const plan = pricingCopy.plans[planId]
  if (!('support' in plan) || !plan.support) return null
  if (planBadge(planId, role)) return null
  return plan.support
}

export function planHighlighted(role: RoleId, planId: PlanId): boolean {
  return pricingCopy.roles.find(r => r.id === role)?.highlights.includes(planId) ?? false
}

export function planTrial(planId: PlanId): string | null {
  const plan = pricingCopy.plans[planId]
  return 'trial' in plan ? plan.trial : null
}

export function exampleCells(priceEuros: number): Record<ExampleRowKey, [string, string]> & { saved: string } {
  const standard = feeBreakdown(priceEuros, 'standard')
  const pro = feeBreakdown(priceEuros, 'pro')
  return {
    percent: [formatEuro(standard.percentCents), formatEuro(pro.percentCents)],
    minimum: [formatEuro(standard.minimumCents), formatEuro(pro.minimumCents)],
    charged: [formatEuro(standard.chargedCents), formatEuro(pro.chargedCents)],
    saved: formatEuro(standard.chargedCents - pro.chargedCents),
  }
}

export function calculatorView(raw: string): {
  price: string
  standard: string
  pro: string
  saved: string
  breakEven: string | null
} {
  const euros = parseTicketPrice(raw)
  const quote = feeQuote(euros)
  const c = pricingCopy.calculator
  return {
    price: quote.free ? c.freeEvent : formatEuro(priceToCents(euros)),
    standard: formatEuro(quote.standardCents),
    pro: formatEuro(quote.proCents),
    saved: quote.free ? c.freeEvents : `${formatEuro(quote.savedCents)} ${c.perTicket}`,
    breakEven: quote.breakEven
      ? `${c.about} ${formatEuro(quote.breakEven.salesCents)} ${c.sales}`
      : quote.free ? null : c.noSaving,
  }
}
