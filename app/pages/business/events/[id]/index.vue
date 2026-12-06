<script setup lang="ts">
/**
 * /business/events/<id> — two tabs. Details: edit the event, see what it still
 * needs, its flyer or — for a festival — the content plan (the panel beside the
 * cards), repeat it weekly, cancel it
 * (stays listed as "Cancelled", everyone who signed up is emailed), archive it.
 * Content plan (?tab=plan): every post it's promoted with, each made with the
 * flyer pipeline. Both stay mounted, so switching keeps unsaved edits.
 *
 * Steps (RAZ-939): the details are worked through in order — what and when →
 * venue → line-up → entry → flyer → publish — one card open at a time. A new
 * draft (?created=…) opens on its first step still to do. Publish (RAZ-1026)
 * is a big button on that step while the event is a draft: one click publishes,
 * then a dialog confirms it, with the event's link.
 */
import { Check, ExternalLink, Repeat, Archive, ArchiveRestore, Sparkles, FileText, Copy, Ban, DoorOpen } from 'lucide-vue-next'
import type { BusinessEventValues } from '~/components/business/BusinessEventForm.vue'
import { toBusinessEventInput } from '~/lib/businessEvent'
import { readableSaveError, type SaveError } from '~/lib/eventSaveError'
import { eventLocalDate } from '#shared/utils/eventTime'
import { eventPath } from '#shared/utils/eventSlug'
import { eventSteps, firstOpenStep, pastEventHints, STEP_CARD, type EventStepKey } from '~/lib/eventSteps'
import { countsAsFestival } from '#shared/utils/entryWord'

definePageMeta({ layout: 'business' })

const route = useRoute()
const { $trpc } = useNuxtApp()
const id = computed(() => String(route.params.id))

type Ev = Awaited<ReturnType<typeof $trpc.businessEvents.get.query>>
const ev = ref<Ev | null>(null)
const hosts = ref<{ username: string; name: string }[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const notice = ref<string | null>(route.query.created === 'draft' ? 'Draft created. Only you can see it: work through the steps, then publish.' : route.query.created ? 'Event created.' : route.query.added ? `@${route.query.added} is in the line-up. Send them their link below so they can confirm.` : null)
const tab = ref<'details' | 'plan'>(route.query.tab === 'plan' ? 'plan' : 'details')
watch(tab, t => navigateTo({ query: { ...route.query, tab: t === 'plan' ? 'plan' : undefined } }, { replace: true }))

async function load() {
  error.value = null
  try {
    const [evData, profileData] = await Promise.all([
      $trpc.businessEvents.get.query({ id: id.value }),
      $trpc.business.myProfiles.query(),
    ])
    ev.value = evData
    hosts.value = profileData.managed.map((p: any) => ({ username: p.username, name: p.name }))
  } catch (e: any) {
    error.value = e?.message || 'Could not load this event.'
  } finally {
    loading.value = false
  }
  // #lineup (from an artist's booking page): the editor renders after the load.
  // The Line-up card opens, so the artist just added can be confirmed (RAZ-988).
  if (route.hash === '#lineup') nextTick(() => formRef.value?.focus('lineup'))
  else if (route.hash) nextTick(() => document.querySelector(route.hash)?.scrollIntoView({ block: 'start' }))
  else if (route.query.created && !guided && ev.value && !ev.value.synced) {
    guided = true
    nextTick(() => goStep(firstOpenStep(steps.value)))
  }
}
onMounted(async () => {
  await load()
  loadHints()
})

// Steps: done / to do from the saved event.
const steps = computed(() => ev.value ? eventSteps(ev.value) : [])
const step = ref<EventStepKey | null>(null)
let guided = false
const festival = computed(() => !!ev.value && countsAsFestival(ev.value))
function goStep(k: EventStepKey) {
  step.value = k
  // A festival isn't one flyer: that step opens the content plan (RAZ-986).
  if (k === 'flyer' && festival.value) {
    tab.value = 'plan'
    return
  }
  tab.value = 'details'
  const card = STEP_CARD[k]
  if (card) formRef.value?.focus(card)
  else nextTick(() => document.getElementById(`ev-step-${k}`)?.scrollIntoView({
    behavior: 'smooth',
    // Publish opens under the step just chosen. Don't jump down the form (RAZ-1026).
    block: k === 'publish' ? 'nearest' : 'start',
  }))
}
// What the host's other events suggest: artists they booked, last time's price.
const hints = ref<{ artists: string[]; price: string | null }>({ artists: [], price: null })
async function loadHints() {
  const host = ev.value?.host?.username
  if (!host || ev.value?.synced) return
  try {
    const l = await $trpc.businessEvents.list.query({ profile: host })
    hints.value = pastEventHints([...l.upcoming, ...l.drafts, ...l.past] as any[], { id: ev.value!.id, artists: ev.value!.artists })
  } catch { /* no suggestions */ }
}

useHead(() => ({ title: `${ev.value?.name || 'Event'} | Business | WeDance` }))

const initial = computed<Partial<BusinessEventValues>>(() => ev.value
  ? {
      hostUsername: ev.value.host?.username ?? '',
      name: ev.value.name, type: ev.value.type, date: ev.value.date, startTime: ev.value.startTime,
      endTime: ev.value.endTime ?? '', endDate: ev.value.endDate ?? '', city: ev.value.city,
      venueUsername: ev.value.venueUsername, venueName: ev.value.venueUsername ? '' : ev.value.venueName,
      venueAddress: ev.value.venueUsername ? '' : ev.value.venueAddress,
      artists: ev.value.artists, coOrganizers: ev.value.coOrganizers ?? [], styles: ev.value.styles, description: ev.value.description,
      cover: ev.value.cover ?? '', ticketUrl: ev.value.ticketUrl ?? '', price: ev.value.price, published: ev.value.published,
      agenda: ev.value.agenda, showAgenda: ev.value.flyerOptions.showAgenda !== false, photos: ev.value.flyerOptions.photos ?? {}, names: ev.value.flyerOptions.names ?? {},
      // The key isn't editable: dancers' plans and picks hang on it.
      festival: ev.value.festival ? (({ key: _k, ...rest }) => rest)(ev.value.festival) : null,
    }
  : {})

const saving = ref(false)
// A refused save, in words, shown in the form's save bar where the Save button is (RAZ-991).
const saveError = ref<SaveError | null>(null)
// After switching organizer, offer to copy flyer styles from the old profile.
const copyLooksOffer = ref<{ from: string; to: string; fromName: string; toName: string } | null>(null)
const copyingLooks = ref(false)
async function copyLooks() {
  if (!copyLooksOffer.value) return
  copyingLooks.value = true
  try {
    const { from, to } = copyLooksOffer.value
    const { copied } = await $trpc.businessFlyers.copyLooks.mutate({ fromUsername: from, toUsername: to })
    notice.value = copied ? `Copied ${copied} flyer ${copied === 1 ? 'style' : 'styles'}.` : 'No new styles to copy.'
    copyLooksOffer.value = null
    panelRef.value?.reload()
  } catch (e: any) {
    error.value = e?.message || 'Could not copy styles.'
  } finally {
    copyingLooks.value = false
  }
}

async function save(v: BusinessEventValues) {
  saving.value = true
  error.value = null
  saveError.value = null
  notice.value = null
  copyLooksOffer.value = null
  try {
    const input = toBusinessEventInput(v)
    const oldHost = ev.value?.host?.username
    const hostChanged = input.hostUsername !== oldHost
    const wasPublished = !!ev.value?.published
    await $trpc.businessEvents.update.mutate({
      id: id.value,
      ...(hostChanged ? input : (() => { const { hostUsername: _h, ...rest } = input; return rest })()),
    })
    // Draft → live is the publish moment (re-saving a live event is not).
    const wentLive = input.published && !wasPublished
    if (wentLive) useTrack().track('event_published', { event_id: id.value, is_festival: !!input.festival, city: input.city || null, style: input.styles?.[0] ?? null })
    await load()
    panelRef.value?.reload()
    captionRef.value?.reload()
    planRef.value?.reload()
    teaserRef.value?.reload()
    notice.value = wentLive ? 'Published. Dancers can see it now.' : 'Saved.'
    // The dialog is the clear end of the setup; the notice stays once it's closed.
    if (wentLive) publishedOpen.value = true
    if (hostChanged && oldHost && input.hostUsername) {
      const oldName = hosts.value.find(h => h.username === oldHost)?.name ?? oldHost
      const newName = hosts.value.find(h => h.username === input.hostUsername)?.name ?? input.hostUsername
      copyLooksOffer.value = { from: oldHost, to: input.hostUsername, fromName: oldName, toName: newName }
    }
    if (pending.value) { const t = pending.value; pending.value = null; await toFlyer(t) }
    if (pendingPost.value) { const t = pendingPost.value; pendingPost.value = null; await toPost(t) }
  } catch (e: any) {
    pending.value = null
    saveError.value = readableSaveError(e, 'Could not save.')
    // Publish sets the flag before the request. If it was refused, a draft goes back to a draft.
    if (!ev.value?.published) formRef.value?.revertPublished()
  } finally {
    saving.value = false
  }
}

const weeks = ref('4')
const repeating = ref(false)
async function repeat() {
  repeating.value = true
  error.value = null
  try {
    const { created } = await $trpc.businessEvents.duplicate.mutate({ id: id.value, weeks: Number(weeks.value) })
    const tz = ev.value?.timezone || 'Europe/Berlin'
    const last = created[created.length - 1]
    notice.value = `Added ${created.length} more ${created.length === 1 ? 'date' : 'dates'}, until ${last ? eventLocalDate(last.startDate, tz).split('-').reverse().join('.') : ''}.`
  } catch (e: any) {
    error.value = e?.message || 'Could not repeat the event.'
  } finally {
    repeating.value = false
  }
}

const formRef = ref<{ dirty: boolean; submit: () => boolean; publish: () => boolean; revertPublished: () => void; focus: (card: string) => void } | null>(null)
const origin = useRequestURL().origin
const publicUrl = computed(() => (ev.value ? `${origin}${eventPath({ id: ev.value.id, name: ev.value.name })}` : ''))
// Opens after a draft goes live, once the save has landed and the link is real.
const publishedOpen = ref(false)
function publishNow() {
  if (saving.value) return
  formRef.value?.publish()
}
const planRef = ref<{ reload: () => Promise<void> } | null>(null)
const teaserRef = ref<{ reload: () => Promise<void> } | null>(null)
// Line-up names for "Add a post · artist".
const lineup = computed(() => (ev.value?.artists ?? []).map((h: string) => ({ username: h, name: ev.value?.flyerOptions?.names?.[h] || h })))

// A content-plan post: like the flyer, made from saved details.
type PostTarget = { postId: string; action: 'make' | 'open' | 'refresh'; batchId?: string }
const pendingPost = ref<PostTarget | null>(null)
async function onPost(t: PostTarget) {
  if (t.action !== 'open' && formRef.value?.dirty) {
    pendingPost.value = t
    if (!formRef.value.submit()) { pendingPost.value = null; tab.value = 'details'; error.value = 'Fix the details first: the posts are made from them.' }
    return
  }
  await toPost(t)
}
async function toPost(t: PostTarget) {
  const base = `/business/events/${id.value}/flyer`
  if (t.action === 'open') return navigateTo({ path: base, query: { post: t.postId, ...(t.batchId ? { batch: t.batchId } : {}) } })
  if (t.action === 'make') return navigateTo({ path: base, query: { post: t.postId } })
  try {
    const { batchId } = await $trpc.businessFlyers.refresh.mutate({ eventId: id.value, postId: t.postId })
    await navigateTo({ path: base, query: { post: t.postId, batch: batchId, refresh: '1' } })
  } catch (e: any) {
    error.value = e?.message || 'Could not refresh the post.'
  }
}
const panelRef = ref<{ reload: () => Promise<void> } | null>(null)
const captionRef = ref<{ reload: () => Promise<void> } | null>(null)

// Flyer actions start from saved details: save first if anything changed.
type FlyerTarget = { action: 'make' | 'refresh' | 'open'; batchId?: string; flyerId?: string }
const pending = ref<FlyerTarget | null>(null)
async function onFlyer(t: FlyerTarget) {
  if (t.action !== 'open' && formRef.value?.dirty) {
    pending.value = t
    if (!formRef.value.submit()) { pending.value = null; error.value = 'Fix the details first: the flyer is made from them.' }
    return
  }
  await toFlyer(t)
}
async function toFlyer(t: FlyerTarget) {
  const base = `/business/events/${id.value}/flyer`
  if (t.action === 'open') return navigateTo({ path: base, query: { batch: t.batchId, flyer: t.flyerId } })
  if (t.action === 'make') return navigateTo(base)
  try {
    const { batchId } = await $trpc.businessFlyers.refresh.mutate({ eventId: id.value })
    await navigateTo({ path: base, query: { batch: batchId, refresh: '1' } })
  } catch (e: any) {
    error.value = e?.message || 'Could not refresh the flyer.'
  }
}
const restoring = ref(false)
async function restore() {
  restoring.value = true
  try {
    await $trpc.businessEvents.restore.mutate({ id: id.value })
    await load()
    notice.value = 'Restored as a draft. Publish it when it’s ready.'
  } catch (e: any) { error.value = e?.message || 'Could not restore it.' } finally { restoring.value = false }
}
// Cancel (RAZ-948): stays listed as "Cancelled"; undo takes the mark off.
const canCancel = computed(() => !!ev.value && ev.value.published && !ev.value.archived && !ev.value.cancelledAt
  && new Date(`${ev.value.endDate || ev.value.date}T${ev.value.endTime || '23:59'}`).getTime() > Date.now() - 86400_000)
async function onCancelled(r: { notified: number }) {
  await load()
  notice.value = r.notified ? `Cancelled. We’re emailing the ${r.notified} ${r.notified === 1 ? 'person' : 'people'} who signed up.` : 'Cancelled. Nobody had signed up yet.'
}
// "It's on again" (RAZ-969): BusinessUncancelEvent offers to email the people told it was off.
async function onUncancelled(r: { notified: number }) {
  await load()
  notice.value = r.notified
    ? `It’s on again. We’re emailing the ${r.notified} ${r.notified === 1 ? 'person' : 'people'} who got the cancellation: “Good news, it’s on again”.`
    : 'It’s on again: the “Cancelled” mark is gone. Nobody was emailed.'
}
async function onDeleted() {
  await navigateTo('/business/events')
}
const confirmArchive = ref(false)
const archiving = ref(false)
async function archive(series = false) {
  archiving.value = true
  try {
    await $trpc.businessEvents.archive.mutate({ id: id.value, series })
    await navigateTo('/business/events')
  } catch (e: any) {
    error.value = e?.message || 'Could not archive the event.'
    archiving.value = false
  }
}
</script>

<template>
  <div>
    <AdminState v-if="loading" kind="loading" />
    <AdminState v-else-if="!ev" kind="error" :message="error || 'Event not found.'" />

    <template v-else>
      <AdminPageHeader
        :eyebrow="ev.host?.name || 'Event'"
        :title="ev.name"
        :back="{ to: '/business/events', label: 'Events' }"
      >
        <Button variant="pill" size="pill-sm" as-child>
          <NuxtLink :to="`/business/events/${ev.id}/door`"><DoorOpen /> Door</NuxtLink>
        </Button>
        <Button v-if="ev.published" variant="outline-pill" size="pill-sm" as-child>
          <NuxtLink :to="eventPath({ id: ev.id, name: ev.name })" target="_blank"><ExternalLink /> View as dancers see it</NuxtLink>
        </Button>
      </AdminPageHeader>

      <AdminState v-if="error" kind="error" :message="error" />
      <p v-if="notice" role="status" class="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-success/10 px-3 py-2 text-sm font-bold text-wd-green-700">
        <Check class="size-4" aria-hidden="true" /> {{ notice }}
      </p>
      <div v-if="copyLooksOffer" class="mt-4 flex flex-wrap items-center gap-3 rounded-2xl bg-secondary/10 p-4 text-sm">
        <p>Copy flyer styles from <span class="font-bold">{{ copyLooksOffer.fromName }}</span> to <span class="font-bold">{{ copyLooksOffer.toName }}</span>?</p>
        <Button type="button" variant="outline-pill" size="pill-sm" :loading="copyingLooks" @click="copyLooks"><Copy /> Copy styles</Button>
        <Button type="button" variant="ghost" size="sm" @click="copyLooksOffer = null">Skip</Button>
      </div>

      <!-- Tabs: both panels stay mounted (v-show), so unsaved details survive a switch. -->
      <Tabs v-if="!ev.synced" v-model="tab" class="mt-4">
        <TabsList>
          <TabsTrigger value="details"><span class="inline-flex items-center gap-1.5"><FileText class="size-4" aria-hidden="true" /> Details</span></TabsTrigger>
          <TabsTrigger value="plan"><span class="inline-flex items-center gap-1.5"><Sparkles class="size-4 text-primary" aria-hidden="true" /> Content plan</span></TabsTrigger>
        </TabsList>
      </Tabs>

      <div v-show="tab === 'details' || ev.synced">
      <div v-if="ev.archived" class="mt-4 flex flex-wrap items-center gap-3 rounded-2xl border-2 border-dashed bg-muted/50 p-4 text-sm" role="status">
        <p class="min-w-0 flex-1"><span class="font-bold">Archived.</span> It’s off WeDance and not listed anywhere. Restore it to bring it back as a draft.</p>
        <Button type="button" variant="outline-pill" size="pill-sm" :loading="restoring" @click="restore"><ArchiveRestore /> Restore</Button>
      </div>
      <div v-if="ev.cancelledAt" class="mt-4 flex flex-wrap items-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/10 p-4 text-sm" role="status" data-testid="event-cancelled-status">
        <Ban class="size-4 shrink-0 text-destructive" aria-hidden="true" />
        <p class="min-w-0 flex-1"><span class="font-bold text-destructive">Cancelled.</span> Still listed on WeDance and your website, crossed out<template v-if="ev.cancelReason">: “{{ ev.cancelReason }}”</template>.</p>
        <BusinessUncancelEvent :id="ev.id" @uncancelled="onUncancelled" />
      </div>
      <p v-if="ev.synced" class="mt-4 rounded-2xl bg-secondary/10 p-4 text-sm" role="status">
        <span class="font-bold">This event comes from wedance.vip.</span>
        <span class="text-muted-foreground"> Check the details and save: it shows as “Checked” to dancers, the daily sync stops overwriting it{{ ev.host ? `, and it moves to ${ev.host.name}’s events` : '' }}. {{ festival ? 'Then draft its content plan.' : 'Then you can make its flyer.' }}</span>
      </p>

      <p v-if="route.query.flyer && !route.query.created" class="mt-4 rounded-2xl bg-secondary/10 p-4 text-sm" role="status">
        <template v-if="festival">
          <span class="font-bold">Check the details, then draft the content plan.</span>
          <span class="text-muted-foreground"> A festival is a series of posts. The programme doesn’t go on one flyer.</span>
        </template>
        <template v-else>
          <span class="font-bold">Check the details, then make the flyer.</span>
          <span class="text-muted-foreground"> What’s here goes on it word for word. The panel shows exactly which words.</span>
        </template>
      </p>

      <BusinessEventSteps v-if="!ev.synced && !ev.archived" v-model="step" :steps="steps" class="mt-4" @go="goStep">
        <template #publish="{ hint }">
          <BusinessEventPublish
            :hint="hint"
            :published="!!ev.published"
            :saving="saving"
            :dirty="!!formRef?.dirty"
            :url="publicUrl"
            :name="ev.name"
            v-model:confirm="publishedOpen"
            @publish="publishNow"
          />
        </template>
      </BusinessEventSteps>

      <BusinessWhosComing id="whos-coming" :event-id="ev.id" :contacts-page="ev.host?.username" class="mt-4 scroll-mt-20" />

      <div class="mt-4 grid gap-5" :class="ev.synced ? '' : 'lg:grid-cols-[minmax(0,1fr)_19rem]'">
        <BusinessEventForm
          ref="formRef"
          :event-id="ev.id"
          :initial="initial"
          :hosts="hosts"
          :labels="{ venue: ev.venueName, host: ev.host?.name }"
          :hints="hints"
          :saving="saving"
          :save-error="saveError"
          :published-box="!!(ev.published || ev.synced || ev.archived)"
          :marked-festival="festival"
          submit-label="Save changes"
          @submit="save"
        />
        <div v-if="!ev.synced" class="order-first grid content-start gap-4 lg:order-none">
          <BusinessPlanTeaser ref="teaserRef" :event-id="ev.id" :festival="festival" :highlight="festival && (!!route.query.flyer || step === 'flyer')" @open="tab = 'plan'" />
          <div v-if="!festival" id="ev-step-flyer" class="scroll-mt-20"><BusinessFlyerPanel ref="panelRef" :event-id="ev.id" :highlight="!!route.query.flyer || step === 'flyer'" @go="onFlyer" /></div>
          <BusinessCaption v-if="!festival" ref="captionRef" :event-id="ev.id" />
        </div>
      </div>

      <section class="mt-8 grid gap-4 sm:grid-cols-2">
        <div class="rounded-2xl border bg-card p-4">
          <h2 class="text-eyebrow font-bold uppercase tracking-[0.3em] text-secondary">Repeat weekly</h2>
          <p class="mt-1 text-sm text-muted-foreground">Copies this event to the same weekday and time, with everything filled in. Save your changes first.</p>
          <div class="mt-3 flex items-end gap-2">
            <Field id="repeat-weeks" label="For the next" class="w-36">
              <Select v-model="weeks" :options="Array.from({ length: 12 }, (_, i) => ({ label: `${i + 1} ${i ? 'weeks' : 'week'}`, value: String(i + 1) }))" size="sm" />
            </Field>
            <Button type="button" variant="outline-pill" size="pill-sm" :loading="repeating" :disabled="formRef?.dirty" @click="repeat"><Repeat /> Repeat</Button>
          </div>
        </div>
        <div v-if="canCancel" class="rounded-2xl border bg-card p-4">
          <h2 class="text-eyebrow font-bold uppercase tracking-[0.3em] text-secondary">Cancel</h2>
          <p class="mt-1 text-sm text-muted-foreground">Not happening? It stays listed as “Cancelled” with your reason, and everyone who signed up gets an email.</p>
          <BusinessCancelEvents :ids="[ev.id]" id-prefix="ev-cancel" class="mt-3" @cancelled="onCancelled" />
        </div>
        <div class="rounded-2xl border bg-card p-4">
          <h2 class="text-eyebrow font-bold uppercase tracking-[0.3em] text-secondary">Archive</h2>
          <template v-if="ev.archived">
            <p class="mt-1 text-sm text-muted-foreground">This event is archived: it’s off WeDance. Restore it to edit and publish it again.</p>
            <Button type="button" variant="outline-pill" size="pill-sm" class="mt-3" :loading="restoring" @click="restore"><ArchiveRestore /> Restore</Button>
          </template>
          <template v-else>
          <p class="mt-1 text-sm text-muted-foreground">Take it off WeDance for now. It moves to Archived, and Restore brings it back as a draft. Nobody is emailed.</p>
          <Button v-if="!confirmArchive" type="button" variant="destructive" size="sm" class="mt-3" @click="confirmArchive = true"><Archive /> Archive event</Button>
          <div v-else class="mt-3 flex flex-wrap items-center gap-2">
            <span class="text-sm font-bold">Archive “{{ ev.name }}”?</span>
            <template v-if="ev.recurring">
              <Button type="button" variant="destructive" size="sm" :loading="archiving" @click="archive(false)">Only this date</Button>
              <Button type="button" variant="destructive" size="sm" :loading="archiving" @click="archive(true)">Every date</Button>
            </template>
            <Button v-else type="button" variant="destructive" size="sm" :loading="archiving" @click="archive(false)">Yes, archive</Button>
            <Button type="button" variant="ghost" size="sm" @click="confirmArchive = false">Keep it</Button>
          </div>
          </template>
          <BusinessDeleteEvents :ids="[ev.id]" :names="[ev.name]" label="Delete this event" class="mt-3" @deleted="onDeleted" />
        </div>
      </section>
      </div>

      <div v-if="!ev.synced" v-show="tab === 'plan'" class="mt-4">
        <BusinessContentPlan ref="planRef" :event-id="ev.id" :lineup="lineup" :festival="festival" @go="onPost" @changed="teaserRef?.reload()" />
      </div>
    </template>
  </div>
</template>
