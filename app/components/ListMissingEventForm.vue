<script setup lang="ts">
/**
 * List a night that isn't on WeDance yet (events.listMissing, RAZ-1079).
 * Any signed-in dancer. A locked city is the city page's; otherwise they pick one.
 */
import { ListEventSchema } from '#shared/validation'

const props = defineProps<{
  city?: string
  lockCity?: boolean
  organizer?: string
  venue?: string
  date?: string
  startTime?: string
  ticketUrl?: string
  name?: string
}>()
const emit = defineEmits<{ listed: [] }>()

const { $trpc } = useNuxtApp()
const { isSignedIn } = useAuth()
const { track } = useTrack()

const form = reactive({
  name: props.name ?? '',
  organizer: props.organizer ?? '',
  venue: props.venue ?? '',
  city: props.city ?? '',
  date: props.date ?? '',
  startTime: props.startTime ?? '',
  ticketUrl: props.ticketUrl ?? '',
  styles: [] as string[],
})
const { errors, validate, reset, fieldAttrs } = useFormValidation(ListEventSchema, form)
const saving = ref(false)
const error = ref<string | null>(null)
const signIn = ref(false)
const pending = ref(false)
type Card = { name: string; path: string; startTime: string; venue: string | null; organizer: string | null }
const done = ref<null | { status: 'listed' | 'already'; event: Card }>(null)
const possible = ref<Card[]>([])

watch(() => props.city, (c) => { if (props.lockCity && c) form.city = c })

function clearResult() {
  error.value = null
  done.value = null
  possible.value = []
}

async function submit(listAnyway = false) {
  error.value = null
  form.startTime = form.startTime.slice(0, 5)
  const result = validate()
  if (!result.success) return
  if (!isSignedIn.value) { pending.value = true; signIn.value = true; return }
  saving.value = true
  try {
    const data = result.data
    const r = await $trpc.events.listMissing.mutate({
      organizer: data.organizer,
      venue: data.venue,
      city: data.city,
      date: data.date,
      startTime: data.startTime,
      name: data.name,
      ticketUrl: data.ticketUrl,
      styles: data.styles,
      listAnyway,
      commit: true,
    })
    track('event_listed', { city: data.city, has_ticket: !!data.ticketUrl, outcome: r.status })
    if (r.status === 'possible') {
      possible.value = r.possible
      return
    }
    possible.value = []
    if (r.event) {
      done.value = { status: r.status === 'already' ? 'already' : 'listed', event: r.event }
      if (r.status === 'listed') emit('listed')
    }
  } catch (e: any) {
    error.value = e?.message || 'That didn’t work. Try again.'
  } finally {
    saving.value = false
  }
}

watch(isSignedIn, (s) => {
  if (s && pending.value) { pending.value = false; signIn.value = false; submit(false) }
})

function again() {
  Object.assign(form, { name: '', organizer: '', venue: '', city: props.lockCity ? (props.city ?? '') : '', date: '', startTime: '', ticketUrl: '', styles: [] })
  reset()
  clearResult()
}
</script>

<template>
  <div>
    <div v-if="done" class="grid gap-3 text-sm" role="status" data-testid="list-event-done">
      <p class="font-bold text-foreground">
        {{ done.status === 'already' ? 'This night is already on WeDance.' : 'It’s on WeDance.' }}
      </p>
      <NuxtLink :to="done.event.path" class="font-bold text-primary underline" data-testid="list-event-link">
        {{ done.event.name }}<template v-if="done.event.venue"> · {{ done.event.venue }}</template>
      </NuxtLink>
      <Button type="button" variant="outline-pill" @click="again">List another</Button>
    </div>

    <form v-else class="grid gap-4" novalidate data-testid="list-event-form" @submit.prevent="submit(false)">
      <Field id="le-organizer" label="Organiser" :error="errors.organizer">
        <Input v-model="form.organizer" placeholder="e.g. Cumbinacion" v-bind="fieldAttrs('organizer', 'le-organizer-error')" />
      </Field>
      <Field id="le-venue" label="Venue" :error="errors.venue">
        <Input v-model="form.venue" placeholder="e.g. La Casita Latin Club" v-bind="fieldAttrs('venue', 'le-venue-error')" />
      </Field>
      <Field v-if="lockCity" id="le-city" label="City">
        <Input :model-value="form.city" disabled />
      </Field>
      <Field v-else id="le-city" label="City" :error="errors.city">
        <CityCombobox v-model="form.city" placeholder="e.g. Munich" v-bind="fieldAttrs('city', 'le-city-error')" />
      </Field>
      <div class="grid gap-4 sm:grid-cols-2">
        <Field id="le-date" label="Date" :error="errors.date">
          <Input v-model="form.date" type="date" v-bind="fieldAttrs('date', 'le-date-error')" />
        </Field>
        <Field id="le-time" label="Doors" :error="errors.startTime">
          <Input v-model="form.startTime" type="time" v-bind="fieldAttrs('startTime', 'le-time-error')" />
        </Field>
      </div>
      <Field id="le-name" label="Event name" optional :error="errors.name">
        <Input v-model="form.name" placeholder="Leave blank to use the organiser’s name" v-bind="fieldAttrs('name', 'le-name-error')" />
      </Field>
      <Field id="le-ticket" label="Ticket link" optional :error="errors.ticketUrl">
        <Input v-model="form.ticketUrl" type="url" inputmode="url" placeholder="https://www.eventbrite.com/…" v-bind="fieldAttrs('ticketUrl', 'le-ticket-error')" />
      </Field>
      <Field id="le-styles" label="Styles" optional :error="errors.styles">
        <DanceStylePicker v-model="form.styles" :popular-count="6" v-bind="fieldAttrs('styles', 'le-styles-error')" />
      </Field>

      <div v-if="possible.length" class="rounded-xl border border-border bg-muted/40 p-3 text-sm" role="status" data-testid="list-event-possible">
        <p class="font-bold text-foreground">This might already be listed.</p>
        <ul class="mt-2 grid gap-1">
          <li v-for="e in possible" :key="e.path">
            <NuxtLink :to="e.path" class="underline">{{ e.name }} · {{ e.startTime }}<template v-if="e.venue"> · {{ e.venue }}</template></NuxtLink>
          </li>
        </ul>
        <Button type="button" variant="outline-pill" class="mt-3" :loading="saving" data-testid="list-event-anyway" @click="submit(true)">It’s a different event</Button>
      </div>

      <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>
      <Button type="submit" variant="pill" :loading="saving" data-testid="list-event-submit">List it</Button>
    </form>

    <SignUpModal v-model:open="signIn" action="signin" />
  </div>
</template>
