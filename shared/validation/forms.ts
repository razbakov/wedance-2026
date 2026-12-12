/**
 * Valibot schemas for every client form. Limits mirror the zod inputs of the
 * matching tRPC procedure (named in each section) so the client catches what
 * the server would reject, with a readable message instead of a zod dump.
 */
import * as v from 'valibot'
import { inviteUrlError } from '../utils/communityGroups'
import { parseInstagramLink } from '../utils/instagram'
import { DANCE_LEVELS } from '../utils/styleLevelMix'
import { MAILING_BODY_MAX, MAILING_SUBJECT_MAX } from '../utils/contactMailing'
import { EVENT_ARTISTS_MAX, PASS_DESCRIPTION_MAX, PRACTICAL_INFO_LINE_MAX, PRACTICAL_INFO_MAX } from '../utils/eventLimits'
import { ARTIST_OFFER_LIMITS, ARTIST_SERVICE_IDS } from '../types/artistOffer'
import {
  DANCE_ROLES,
  clearableWebUrl,
  commaList,
  email,
  isoDate,
  newPassword,
  notCollected,
  optionalEmail,
  optionalHandle,
  optionalInstagram,
  optionalIsoDate,
  optionalIsoTime,
  optionalText,
  optionalWebUrl,
  requiredHandle,
  requiredText,
  trimmedText,
  webUrl,
} from './fields'

// ── Auth (auth.login / register / requestMagicLink / resetPassword) ──────────

export const LoginSchema = v.object({
  email: email(),
  password: v.pipe(v.string(), v.nonEmpty('Password is required.')),
})

export const RegisterSchema = v.object({
  name: requiredText('Name is required.'),
  email: email(),
  password: newPassword(),
})

export const RecoverySchema = v.object({
  email: email(),
})

/** Event poll (RAZ-718): the answer already counts, the email only confirms it. */
export const RsvpEmailSchema = v.object({
  email: email(),
})

// rsvp.shareContact — "Let <page> keep in touch" (phone ≤ 40, CONTACT_PHONE_MAX).
export const RsvpContactSchema = v.object({
  phone: optionalText(40, 'Keep the number under 40 characters.'),
})

// rsvp.signUp — the contact step of signing up for a class (RAZ-995). Signed out: name, email, phone;
// signed in: just the phone (and only when the account has none). Limits mirror the zod input.
// The phone is required for classes and anything paid (shared/utils/eventSignup.ts signupNeedsPhone).
const signupPhone = (required: boolean) => v.pipe(
  v.string(),
  v.trim(),
  v.maxLength(40, 'Keep the number under 40 characters.'),
  v.check(s => (!required && !s) || s.replace(/\D/g, '').length >= 7, required ? 'Enter your phone, so the organiser can reach you about this event.' : 'Enter a full phone number.'),
)
export const signupGuestSchema = (phoneRequired: boolean) => v.object({
  name: v.pipe(
    v.string(), v.trim(), v.nonEmpty('Enter your first and last name.'), v.maxLength(120, 'Keep your name under 120 characters.'),
    v.check(s => s.split(/\s+/).filter(Boolean).length >= 2, 'Enter your first and last name, as the organiser will see it.'),
  ),
  email: email(),
  phone: signupPhone(phoneRequired),
  partnerName: optionalText(120, 'Keep the name under 120 characters.'),
})
export const signupMemberSchema = (phoneRequired: boolean) => v.object({
  phone: signupPhone(phoneRequired),
  partnerName: optionalText(120, 'Keep the name under 120 characters.'),
})

export const ResetPasswordSchema = v.pipe(
  v.object({
    password: newPassword(),
    confirmPassword: v.string(),
  }),
  v.forward(
    v.partialCheck(
      [['password'], ['confirmPassword']],
      ({ password, confirmPassword }) => password === confirmPassword,
      'Passwords do not match.',
    ),
    ['confirmPassword'],
  ),
)

const TICKET_EMAIL_MESSAGE = 'Please enter the email you used to buy your ticket.'
export const ClaimTicketSchema = v.object({
  email: email(TICKET_EMAIL_MESSAGE, TICKET_EMAIL_MESSAGE),
})

// ── Account (auth.completeOnboarding / profile.update / auth.changePassword) ──

/** Only the fields the chosen persona collects are validated; the rest drop out. */
export function onboardingDetailsSchema(collects: { city?: boolean; styles?: boolean; role?: boolean }) {
  return v.object({
    city: collects.city ? requiredText('Please tell us your city.') : notCollected(),
    danceStyles: collects.styles
      ? v.pipe(v.array(v.string()), v.minLength(1, 'Pick at least one dance style.'))
      : notCollected(),
    role: collects.role ? v.pipe(v.string(), v.picklist(DANCE_ROLES, 'Choose lead, follow, or both.')) : notCollected(),
  })
}

const SOCIAL_MAX = 200
export const ProfileSettingsSchema = v.object({
  name: requiredText('Name is required.'),
  // Blank city / bio / socials are sent as '' — that clears them.
  city: trimmedText(),
  danceStyles: v.array(v.string()),
  danceLevels: v.record(v.string(), v.picklist(DANCE_LEVELS)),
  role: v.pipe(v.string(), v.transform(s => s || undefined), v.optional(v.picklist(DANCE_ROLES))),
  // '' clears the photo (sets null in db); a Cloudinary URL is stored as-is.
  photo: clearableWebUrl('Enter a valid image URL.'),
  bio: v.pipe(trimmedText(), v.maxLength(500, 'Keep your bio under 500 characters.')),
  instagram: v.pipe(trimmedText(), v.maxLength(SOCIAL_MAX, 'Instagram handle is too long.')),
  youtube: v.pipe(trimmedText(), v.maxLength(SOCIAL_MAX, 'YouTube handle is too long.')),
  website: v.pipe(trimmedText(), v.maxLength(SOCIAL_MAX, 'Website is too long.')),
  profilePublic: v.boolean(),
})

export const ChangePasswordSchema = v.object({
  current: v.pipe(v.string(), v.nonEmpty('Enter your current password.')),
  next: newPassword('Enter a new password.'),
})

/** Typing your exact name confirms account deletion. */
export function deleteAccountSchema(name: string | null | undefined) {
  return v.object({
    confirmation: v.pipe(v.string(), v.check(s => !!name && s === name, `Please type "${name ?? ''}" to confirm.`)),
  })
}

// ── Plan & goals (client-side state) ─────────────────────────────────────────

export const GoalSchema = v.object({
  title: requiredText('Name your goal.'),
  why: v.optional(trimmedText(), ''),
})

export const PartnerNameSchema = v.object({
  name: requiredText('Add your partner’s name.'),
})

const CONTACT_LINK_RE = /^https?:\/\/(wa\.me|chat\.whatsapp\.com|t\.me|telegram\.me)\//i

export const RidePostSchema = v.object({
  type: v.picklist(['offering', 'looking']),
  originCity: requiredText('Add the city you\u2019re leaving from.'),
  date: isoDate('Pick a date.'),
  seats: v.optional(v.pipe(
    v.number('Enter the number of seats.'),
    v.integer('Seats must be a whole number.'),
    v.minValue(1, 'Offer at least 1 seat.'),
    v.maxValue(6, 'You can offer up to 6 seats.'),
  )),
  contactLink: v.optional(v.pipe(
    v.string(),
    v.trim(),
    v.transform(s => s || undefined),
    v.optional(v.pipe(
      v.string(),
      v.url('Enter a valid link.'),
      v.regex(CONTACT_LINK_RE, 'Use a WhatsApp (wa.me) or Telegram (t.me) link.'),
    )),
  )),
})

// Dance card on a festival page (role, styles, name, city).
export const DanceCardSchema = v.object({
  role: v.pipe(v.unknown(), v.picklist(['lead', 'follow'], 'Pick lead or follow.')),
  styles: v.pipe(v.array(v.string()), v.minLength(1, 'Pick at least one style.')),
})

export const DiscoverProfileSchema = v.object({
  name: requiredText('Name is required.'),
  city: requiredText('City is required.'),
})

export const DanceFeedbackSchema = v.object({
  text: requiredText('Write a few words first.'),
})

// ── Event inquiry (feedback.inquiry) ────────────────────────────────────────

export const EventInquirySchema = v.object({
  eventType: optionalText(100, 'Keep the event type under 100 characters.'),
  date: optionalText(100, 'Keep the date under 100 characters.'),
  city: optionalText(100, 'Keep the city under 100 characters.'),
  guests: optionalText(100, 'Keep the guest count under 100 characters.'),
  needs: v.pipe(
    requiredText('Tell us what you need for your event.'),
    v.maxLength(3000, 'Please keep it under 3,000 characters.'),
  ),
  name: optionalText(160, 'Keep your name under 160 characters.'),
  email: email('Add your email so we can reply.'),
})

// ── Community (feedback.report / giveaway.enter / cityVideo.submit /
//    askLocals.ask + recommend / review.create / election.nominate) ─────────

export const ReportProblemSchema = v.object({
  description: v.pipe(
    requiredText('Please describe what went wrong.'),
    v.maxLength(5000, 'Please keep it under 5,000 characters.'),
  ),
  email: optionalEmail(),
})

export const GiveawayEntrySchema = v.object({
  email: email('Enter your email to join.'),
})

export const VideoSubmissionSchema = v.object({
  title: v.pipe(
    requiredText('Give your video a title.'),
    v.minLength(2, 'Title must be at least 2 characters.'),
    v.maxLength(120, 'Keep the title under 120 characters.'),
  ),
  videoUrl: webUrl('Paste the link to your video.', 'Paste the full video link, starting with https://'),
  danceStyle: optionalText(60, 'Keep the dance style under 60 characters.'),
  email: email(),
})

export const AskLocalsSchema = v.object({
  question: v.pipe(
    trimmedText(),
    v.minLength(3, 'Ask a real question.'),
    v.maxLength(280, 'Keep your question under 280 characters.'),
  ),
})

export const RecommendPlaceSchema = v.object({
  targetType: v.picklist(['organizer', 'venue']),
  targetName: v.pipe(
    trimmedText(),
    v.minLength(2, 'Name the organizer or venue.'),
    v.maxLength(160, 'Keep the name under 160 characters.'),
  ),
  text: optionalText(1000, 'Keep it under 1,000 characters.'),
})

export const ReviewSchema = v.object({
  rating: v.pipe(
    v.number('Pick a rating.'),
    v.integer('Pick a rating.'),
    v.minValue(1, 'Pick a rating from 1 to 5 stars.'),
    v.maxValue(5, 'Pick a rating from 1 to 5 stars.'),
  ),
  text: optionalText(1000, 'Keep your review under 1,000 characters.'),
})

export const NominationSchema = v.object({
  guidelines: v.pipe(
    trimmedText(),
    v.minLength(20, 'Describe the guidelines you would run on (at least a sentence or two).'),
    v.maxLength(8000, 'Keep your guidelines under 8,000 characters.'),
  ),
  statement: optionalText(600, 'Keep your statement under 600 characters.'),
})

// ── Bookings & gigs (booking.request / gigs.create) ──────────────────────────

export function bookingRequestSchema({ free }: { free: boolean }) {
  return v.object({
    spaceId: requiredText('Pick an area to book.'),
    title: v.pipe(requiredText('Give your event a name.'), v.maxLength(160, 'Keep the event name under 160 characters.')),
    eventType: v.pipe(trimmedText(), v.maxLength(40)),
    styles: v.array(v.string()),
    eventDate: optionalIsoDate(),
    startTime: optionalIsoTime('Pick a valid start time.'),
    endTime: optionalIsoTime('Pick a valid end time.'),
    artists: commaList(),
    organizerHandle: optionalText(160, 'Keep the organiser handle under 160 characters.'),
    message: optionalText(2000, 'Keep your message under 2,000 characters.'),
    name: optionalText(160, 'Keep your name under 160 characters.'),
    headcount: v.pipe(
      v.union([v.string(), v.number()]),
      v.transform(n => (n === '' ? undefined : Number(n))),
      v.optional(v.pipe(
        v.number('Guests must be a number.'),
        v.integer('Guests must be a whole number.'),
        v.minValue(1, 'Guests must be at least 1.'),
        v.maxValue(100000, 'That’s a lot of guests — check the number.'),
      )),
    ),
    email: email('Add an email so the moderator can reply.'),
    terms: v.pipe(v.boolean(), v.literal(true, free ? 'Please agree to the community guidelines.' : 'Please accept the booking terms.')),
  })
}

export const GigSchema = v.object({
  kind: v.picklist(['role', 'offer']),
  category: requiredText('Pick a service category.'),
  title: requiredText('Give your offering a title.'),
  posterName: requiredText('Add your name or artist name.'),
  posterType: requiredText('Pick who is posting.'),
  location: requiredText('Add your location or base.'),
  styles: v.array(v.string()),
  when: requiredText('Say when you’re available.'),
  compensation: requiredText('Add your rate (or “On request”).'),
  deadline: optionalIsoDate('Pick a valid deadline.'),
  contactEmail: email('Add a contact email.'),
  contactUrl: optionalWebUrl(),
  entityUrl: optionalWebUrl(),
})

// ── Organizers (festival.submitDraft wizard steps) ───────────────────────────

export const FestivalBasicsSchema = v.pipe(
  v.object({
    name: requiredText('Festival name is required.'),
    startDate: v.pipe(v.string(), v.nonEmpty('Start date is required.')),
    endDate: v.pipe(v.string(), v.nonEmpty('End date is required.')),
  }),
  v.forward(
    v.partialCheck(
      [['startDate'], ['endDate']],
      ({ startDate, endDate }) => !startDate || !endDate || endDate >= startDate,
      'End date must be on or after start date.',
    ),
    ['endDate'],
  ),
)

export const FestivalVenueSchema = v.object({
  name: requiredText('Venue name is required.'),
  address: requiredText('Venue address is required.'),
})

// Lineup / schedule / ticket rows; the page prefixes "Artist 2: …".
export const FestivalArtistSchema = v.object({ name: requiredText('name is required.') })
export const FestivalWorkshopSchema = v.object({ title: requiredText('title is required.') })
export const FestivalTicketSchema = v.object({ name: requiredText('name is required.') })

// ── Admin (communityGroup.create / giveaway.create) ──────────────────────────

// Admin → Community groups "New": the city comes from <CityCombobox> (its slug), the styles from <DanceStylePicker>.
export const CommunityGroupSchema = v.object({
  citySlug: requiredText('Pick the city.'),
  name: requiredText('Add the group name.'),
  platform: v.picklist(['whatsapp', 'telegram', 'facebook', 'instagram', 'other']),
  inviteUrl: webUrl('Add the invite URL.'),
  styles: v.array(v.string()),
  source: optionalText(),
  verified: v.boolean(),
})

// The group's admin and how to reach them (communityGroup.setAdmin, RAZ-967). Both optional: blank clears.
export const GroupAdminSchema = v.object({
  adminName: optionalText(120, 'Keep the name under 120 characters.'),
  adminContact: optionalText(200, 'Keep the contact under 200 characters.'),
})

// A dancer lists a night that isn't on WeDance yet (events.listMissing, RAZ-1079).
export const ListEventSchema = v.object({
  name: optionalText(160, 'Keep the name under 160 characters.'),
  organizer: v.pipe(requiredText('Who is organising it?'), v.maxLength(160, 'Keep the name under 160 characters.')),
  venue: v.pipe(requiredText('Where is it?'), v.maxLength(160, 'Keep the name under 160 characters.')),
  city: v.pipe(requiredText('Which city?'), v.maxLength(120, 'Keep the city under 120 characters.')),
  date: isoDate('Pick the date.'),
  startTime: v.pipe(v.string(), v.trim(), v.regex(/^\d{2}:\d{2}$/, 'Pick the time.')),
  ticketUrl: optionalWebUrl(),
  styles: v.pipe(v.array(v.string()), v.maxLength(8, 'Pick up to 8 styles.')),
})

// A dancer shares a local group (communityGroup.submit): the link must be that platform's invite link.
export const SubmitGroupSchema = v.pipe(
  v.object({
    name: v.pipe(requiredText('Add the group’s name.'), v.maxLength(120, 'Keep the name under 120 characters.')),
    platform: v.picklist(['whatsapp', 'telegram', 'facebook', 'other']),
    inviteUrl: webUrl('Paste the group’s invite link.'),
    // From <DanceStylePicker>; the router takes at most 10.
    styles: v.pipe(v.array(v.string()), v.maxLength(10, 'Pick up to 10 styles.')),
    description: optionalText(300, 'Keep it under 300 characters.'),
  }),
  v.forward(
    v.check(i => !inviteUrlError(i.platform, i.inviteUrl), 'That isn’t an invite link of this platform.'),
    ['inviteUrl'],
  ),
)

// An official channel of a city's WeDance page (cityChannels.saveChannel).
export const CityChannelSchema = v.pipe(
  v.object({
    name: v.pipe(requiredText('Add the channel’s name.'), v.maxLength(120, 'Keep the name under 120 characters.')),
    platform: v.picklist(['telegram', 'whatsapp', 'instagram', 'facebook', 'other']),
    inviteUrl: webUrl('Paste the channel’s link.'),
    telegramChatId: optionalText(80),
    description: optionalText(300, 'Keep it under 300 characters.'),
  }),
  v.forward(
    v.check(i => !inviteUrlError(i.platform, i.inviteUrl), 'That link doesn’t match the platform.'),
    ['inviteUrl'],
  ),
)

export const GiveawaySchema = v.pipe(
  v.object({
    citySlug: requiredText('Pick the city.'),
    sponsorName: requiredText('Add the sponsor name.'),
    title: requiredText('Add a title.'),
    description: requiredText('Add a short description.'),
    prizeDescription: requiredText('Describe the prize.'),
    ctaUrl: webUrl('Add the CTA URL.'),
    imageUrl: optionalWebUrl(),
    termsUrl: optionalWebUrl(),
    startsAt: isoDate('Pick a start date.'),
    endsAt: isoDate('Pick an end date.'),
    status: v.picklist(['active', 'ended', 'draft']),
  }),
  v.forward(
    v.partialCheck(
      [['startsAt'], ['endsAt']],
      ({ startsAt, endsAt }) => !startsAt || !endsAt || endsAt > startsAt,
      'End date must be after the start date.',
    ),
    ['endsAt'],
  ),
)

// ── Business (business.update artistOffer, RAZ-1084) ────────────────────────

const ArtistSongSchema = v.pipe(
  v.object({
    title: v.pipe(v.string(), v.trim(), v.maxLength(ARTIST_OFFER_LIMITS.title, 'Keep the song title under 120 characters.')),
    by: v.pipe(v.string(), v.trim(), v.maxLength(ARTIST_OFFER_LIMITS.by, 'Keep that under 80 characters.')),
    url: optionalWebUrl('Paste a full link, starting with https://'),
  }),
  v.forward(
    v.partialCheck(
      [['title'], ['by'], ['url']],
      (input) => !(input.by || input.url) || !!input.title,
      'Add the song title.',
    ),
    ['title'],
  ),
)

/** Song list, services and a pricing note the artist writes. A blank price stays blank. */
export const ArtistOfferSchema = v.object({
  services: v.pipe(v.array(v.picklist(ARTIST_SERVICE_IDS)), v.maxLength(ARTIST_SERVICE_IDS.length)),
  pricing: v.pipe(v.string(), v.trim(), v.maxLength(ARTIST_OFFER_LIMITS.pricing, 'Keep the pricing note under 400 characters.')),
  songs: v.pipe(v.array(ArtistSongSchema), v.maxLength(ARTIST_OFFER_LIMITS.songs, 'A song list can hold 40 songs.')),
})

// ── Business (business.create) ───────────────────────────────────────────────

export const BusinessCreateSchema = v.object({
  type: v.picklist(['artist', 'venue', 'organizer', 'promoter']),
  instagram: optionalInstagram(),
  name: v.pipe(requiredText('Add a name.'), v.maxLength(120, 'Keep the name under 120 characters.')),
  city: optionalText(120),
  handle: optionalHandle(),
})

export const RenameHandleSchema = v.object({
  handle: requiredHandle('Pick a handle.'),
})

// ── Business (eventImport.fromInstagram) ─────────────────────────────────────

/** "Paste an Instagram post" on the new-event page (#453): a post or reel link, not a page. */
export const InstagramPostImportSchema = v.object({
  url: v.pipe(
    v.string(), v.trim(), v.nonEmpty('Paste the link of the post.'), v.maxLength(500, 'That link is too long.'),
    v.check(s => !!parseInstagramLink(s), 'Paste an Instagram link, like instagram.com/p/…'),
    v.check(s => parseInstagramLink(s)?.kind !== 'profile', 'That’s a page, not a post: open the event’s post and copy its link.'),
  ),
  profile: v.pipe(v.string(), v.nonEmpty('Pick who runs this event.')),
})

// ── Business (businessEvents.create / copy — the new-event start, RAZ-939) ───

/**
 * "From scratch": Run by, type, music, date and start time. The name is
 * suggested (shared/utils/eventStart.ts) and may be left as it is.
 */
export const EventStartSchema = v.object({
  hostUsername: v.pipe(v.string(), v.nonEmpty('Pick who runs this event.')),
  type: v.picklist(['Party', 'Workshop', 'Course', 'Festival', 'Weekender', 'Congress', 'Concert', 'Show'], 'Pick a type.'),
  styles: v.pipe(v.array(v.string()), v.maxLength(20, 'Pick up to 20 styles.')),
  date: isoDate('Pick a date.'),
  startTime: v.pipe(v.string(), v.nonEmpty('Pick a start time.'), v.isoTime('Pick a valid start time.')),
  name: optionalText(160, 'Keep the name under 160 characters.'),
  published: v.boolean(),
})

/** "Like my last event": which event, its new date, and how many weeks after. */
export const EventCopySchema = v.object({
  id: v.pipe(v.string(), v.nonEmpty('Pick the event to copy.')),
  date: isoDate('Pick the new date.'),
  repeatWeeks: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(12)),
})

// ── Business (businessEvents.cancel — RAZ-948) ───────────────────────────────

// ── Team (businessTeam.lookupToAdd / addMember / inviteByEmail, RAZ-1106) ──

const teamRole = v.picklist(['editor', 'owner'], 'Pick a role.')

/**
 * One field on the team page. An account is added; a full email with no account
 * is invited. Title is set on the member afterwards. Limits mirror lookupToAdd.
 */
export const TeamPersonSchema = v.object({
  who: v.pipe(v.string(), v.trim(), v.nonEmpty('Enter an email or @handle.'), v.maxLength(200, 'Keep it under 200 characters.')),
  role: teamRole,
})

/** Cancel one or several events: an optional short reason, shown on the event and in the email. */
export const EventCancelSchema = v.object({
  reason: optionalText(280, 'Keep the reason under 280 characters.'),
})

// ── Business (contactMailing.send / sendTest — RAZ-975) ──────────────────────

/** An email to a page's contacts: a subject and the text (plain; `{first_name}` is filled per person). */
export const ContactMailingSchema = v.object({
  subject: v.pipe(requiredText('Write a subject.'), v.maxLength(MAILING_SUBJECT_MAX, `Keep the subject under ${MAILING_SUBJECT_MAX} characters.`)),
  body: v.pipe(requiredText('Write what you want to say.'), v.maxLength(MAILING_BODY_MAX, `Keep it under ${MAILING_BODY_MAX} characters.`)),
})

// ── Business (businessEvents.update — RAZ-991) ───────────────────────────────

/**
 * The editor's size limits (`shared/utils/eventLimits.ts`), checked before Save so
 * a too-long line is flagged where it is instead of failing on the server. Paths
 * match the form (`festival.practicalInfo.11`), so each error lands on its row.
 */
export const EventLimitsSchema = v.object({
  artists: v.pipe(v.array(v.string()), v.maxLength(EVENT_ARTISTS_MAX, `Keep the line-up to ${EVENT_ARTISTS_MAX} artists.`)),
  festival: v.nullish(v.object({
    practicalInfo: v.optional(v.pipe(
      v.array(v.pipe(v.string(), v.trim(), v.maxLength(PRACTICAL_INFO_LINE_MAX, `Keep each line under ${PRACTICAL_INFO_LINE_MAX} characters, or split it in two.`))),
      v.maxLength(PRACTICAL_INFO_MAX, `Keep practical info to ${PRACTICAL_INFO_MAX} lines.`),
    )),
    passes: v.optional(v.array(v.object({
      description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(PASS_DESCRIPTION_MAX, `Keep what's included under ${PASS_DESCRIPTION_MAX} characters.`))),
    }))),
  })),
})
