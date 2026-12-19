<script setup lang="ts">
import { sizedImage, IMG } from '#shared/utils/image'
/**
 * /business/network/<handle> — edit a profile you manage: details, photos (one is the main
 * photo used on cards and flyers), links (with the business's other Instagram accounts),
 * venue details for venues, its handle, duplicates to merge into this page, and (owners) deleting it.
 */
import { ExternalLink, Star, Trash2, Check, Users, Palette, Inbox, Globe, Contact, X, Rocket } from 'lucide-vue-next'
import { parseInstagramHandle } from '#shared/utils/instagram'
import { ARTIST_EVENT_TYPES, ARTIST_EVENT_TYPE_LABELS, type ArtistEventType } from '#shared/utils/artistSearch'
import { citySlug } from '#shared/utils/citySearch'
import type { VenueDetailsValue } from '~/components/business/BusinessVenueDetails.vue'
import { venueInfoToForm, venueInfoFromForm } from '#shared/types/venueInfo'
import { artistOfferToForm, type ArtistOfferForm } from '#shared/types/artistOffer'
import type { Room } from '~/components/business/BusinessVenueRooms.vue'

definePageMeta({ layout: 'business' })

const route = useRoute()
const { $trpc } = useNuxtApp()
const username = computed(() => String(route.params.username))

type Profile = Awaited<ReturnType<typeof $trpc.business.get.query>>
const loaded = ref<Profile | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)

const form = reactive({
  name: '', city: '', bio: '', styles: [] as string[],
  instagram: '', website: '', facebook: '',
  // Other Instagram accounts this business has had (#458): they help find this page, never shown.
  instagramAliases: [] as string[],
  photo: null as string | null,
  photos: [] as { url: string }[],
  // Promoter pages: this promoter is an influencer (their deliverable is content).
  influencer: false,
  // Artists: private events they play, and cities they travel to (RAZ-1086).
  eventTypes: [] as ArtistEventType[],
  serviceAreas: [] as { city: string; citySlug: string }[],
})
// Venues: their details and rooms.
const venue = reactive<VenueDetailsValue>({ address: '', venueType: '', floorType: '', capacity: null, amenities: [], openingHours: [], floorPlan: null, contact: {}, info: venueInfoToForm(null) })
const rooms = ref<Room[]>([])
const offer = reactive<ArtistOfferForm>({ services: [], pricing: '', songs: [] })
const offerForm = ref<{ validate: () => { success: boolean; data?: { services: ArtistOfferForm['services']; pricing: string; songs: { title: string; by: string; url?: string }[] } } } | null>(null)
const keptRooms = ref<string[]>([])
const newPhoto = ref('')
// Last loaded/saved state — drives the honest Saved / Unsaved label.
const snapshot = ref('')
const state = () => JSON.stringify([form, venue, rooms.value, offer])
const dirty = computed(() => !!snapshot.value && state() !== snapshot.value)

const SOCIALS = ['instagram', 'website', 'facebook'] as const
function socialOf(p: Profile, platform: string) {
  return p.socials.find(s => s.platform.toLowerCase() === platform)?.url ?? ''
}

// New handle: the editor moves to its new address (the old one now redirects).
async function onRenamed(handle: string) {
  await navigateTo(`/business/network/${handle}`, { replace: true })
}

// Deleted: back to Business home, where the page is gone from the list.
const businessProfile = useBusinessProfile()
const profilesVersion = useBusinessProfilesVersion()
async function onDeleted(gone: string) {
  if (businessProfile.value === gone) businessProfile.value = ''
  profilesVersion.value++
  await navigateTo('/business', { replace: true })
}

// quiet: refresh in place (after a merge) without unmounting the page.
async function load(quiet = false) {
  if (!quiet) loading.value = true
  error.value = null
  try {
    const p = await $trpc.business.get.query({ username: username.value })
    loaded.value = p
    Object.assign(form, {
      name: p.name, city: p.city, bio: p.bio, styles: [...p.styles],
      instagram: socialOf(p, 'instagram'), website: socialOf(p, 'website'), facebook: socialOf(p, 'facebook'),
      instagramAliases: [...p.instagramAliases],
      photo: p.photo,
      // Older profiles only have the single photo — show it in the gallery.
      photos: p.photos.length ? [...p.photos] : (p.photo ? [{ url: p.photo }] : []),
      influencer: p.influencer,
      eventTypes: [...p.eventTypes],
      serviceAreas: p.serviceAreas.map(area => ({ ...area })),
    })
    Object.assign(offer, artistOfferToForm(p.artistOffer))
    offer.songs = artistOfferToForm(p.artistOffer).songs
    Object.assign(venue, {
      address: p.address, venueType: p.venueType, floorType: p.floorType, capacity: p.capacity,
      amenities: [...p.amenities], openingHours: p.openingHours.map(h => ({ ...h })), floorPlan: p.floorPlan, contact: { ...p.contact },
      info: venueInfoToForm(p.venueInfo),
    })
    rooms.value = p.type === 'venue'
      ? (await $trpc.business.spaces.query({ username: username.value })).map((r: any) => ({ id: r.id, name: r.name, capacity: r.capacity, floorType: r.floorType ?? '', priceInfo: r.priceInfo ?? '', description: r.description ?? '', imageUrl: r.imageUrl }))
      : []
    snapshot.value = state()
  } catch (e: any) {
    error.value = e?.message || 'Could not load this profile.'
  } finally {
    loading.value = false
  }
}
onMounted(() => load())
useHead(() => ({ title: `${loaded.value?.name ?? 'Profile'} | Business | WeDance` }))

// Each upload lands in newPhoto; move it into the gallery.
watch(newPhoto, (url) => {
  if (!url) return
  form.photos.push({ url })
  if (!form.photo) form.photo = url
  newPhoto.value = ''
})
const newAlias = ref('')
const aliasError = ref<string | undefined>()
function addAlias() {
  const h = parseInstagramHandle(newAlias.value)
  aliasError.value = h ? undefined : 'Paste a link like instagram.com/name, or @name.'
  if (!h) return
  if (h !== parseInstagramHandle(form.instagram) && !form.instagramAliases.includes(h)) form.instagramAliases.push(h)
  newAlias.value = ''
}
// Swap: this alias becomes the main account, the main one becomes an alias.
function makeMainInstagram(h: string) {
  const main = parseInstagramHandle(form.instagram)
  form.instagramAliases = [...form.instagramAliases.filter(a => a !== h), ...(main ? [main] : [])]
  form.instagram = `https://instagram.com/${h}`
}

const newArea = ref('')
const areaError = ref<string | undefined>()
function toggleEventType(type: ArtistEventType, on: boolean) {
  form.eventTypes = on ? [...form.eventTypes, type] : form.eventTypes.filter(t => t !== type)
}
function addServiceArea() {
  const city = newArea.value.trim()
  areaError.value = city ? undefined : 'Choose a city.'
  if (!city) return
  const slug = citySlug(city)
  if (!slug) { areaError.value = 'Choose a city.'; return }
  if (slug === citySlug(form.city)) { areaError.value = 'That’s already the city on this page.'; return }
  if (!form.serviceAreas.some(area => area.citySlug === slug)) form.serviceAreas.push({ city, citySlug: slug })
  newArea.value = ''
}
function removeServiceArea(slug: string) {
  form.serviceAreas = form.serviceAreas.filter(area => area.citySlug !== slug)
}

function removePhoto(url: string) {
  form.photos = form.photos.filter(p => p.url !== url)
  if (form.photo === url) form.photo = form.photos[0]?.url ?? null
}

const nameError = ref<string | undefined>()
const saving = ref(false)
const savedAt = ref<number | null>(null)
async function save() {
  nameError.value = form.name.trim() ? undefined : 'The name can’t be empty.'
  if (nameError.value) return
  const offerResult = profileType.value === 'artist' ? offerForm.value?.validate() : undefined
  if (offerResult && !offerResult.success) return
  saving.value = true
  error.value = null
  try {
    const p = loaded.value!
    // Keep socials we don't edit here (e.g. YouTube) untouched.
    const others = p.socials.filter(s => !SOCIALS.includes(s.platform.toLowerCase() as any))
    const socials = [
      ...others,
      ...SOCIALS.filter(k => form[k].trim()).map(k => ({ platform: k, url: form[k].trim() })),
    ]
    await $trpc.business.update.mutate({
      username: username.value,
      type: profileType.value as any,
      name: form.name,
      city: form.city,
      bio: form.bio,
      styles: form.styles,
      socials,
      instagramAliases: form.instagramAliases,
      photo: form.photo,
      photos: form.photos,
      ...(profileType.value === 'promoter' ? { influencer: form.influencer } : {}),
      ...(profileType.value === 'artist' ? { eventTypes: form.eventTypes, serviceAreas: form.serviceAreas } : {}),
      ...(profileType.value === 'artist' && offerResult?.success ? {
        artistOffer: {
          services: offerResult.data!.services,
          pricing: offerResult.data!.pricing,
          songs: offerResult.data!.songs.filter(s => s.title).map(s => ({
            title: s.title,
            ...(s.by ? { by: s.by } : {}),
            ...(s.url ? { url: s.url } : {}),
          })),
        },
      } : {}),
      ...(p.type === 'venue' ? {
        address: venue.address, floorType: venue.floorType, venueType: venue.venueType,
        capacity: venue.capacity || null, amenities: venue.amenities, openingHours: venue.openingHours.filter(h => h.hours.trim()),
        floorPlan: venue.floorPlan || null,
        venueInfo: venueInfoFromForm(venue.info),
        contact: Object.fromEntries(Object.entries(venue.contact).map(([k, v]) => [k, String(v ?? '').trim()]).filter(([, v]) => v)),
      } : {}),
    })
    if (p.type === 'venue') {
      const r = await $trpc.business.saveSpaces.mutate({
        username: username.value,
        // Rooms without a name aren't saved.
        spaces: rooms.value.filter(x => x.name.trim()).map(x => ({ ...x, capacity: x.capacity || null })),
      })
      keptRooms.value = r.kept
    }
    savedAt.value = Date.now()
    await load()
  } catch (e: any) {
    error.value = e?.message || 'Could not save.'
  } finally {
    saving.value = false
  }
}

const typeLabel: Record<string, string> = { artist: 'Artist', venue: 'Venue', organizer: 'Organizer', promoter: 'Promoter' }
const profileTypes = [
  { value: 'artist', label: 'Artist' },
  { value: 'venue', label: 'Venue' },
  { value: 'organizer', label: 'Organizer' },
  { value: 'promoter', label: 'Promoter' },
]
const profileType = ref('')
watch(() => loaded.value?.type, (t) => { if (t) profileType.value = t }, { immediate: true })
const photoHint = computed(() => loaded.value?.type === 'artist'
  ? 'Organizers can use your main photo on line-ups and event flyers. Upload a sharp, well-lit photo.'
  : 'The main photo appears on your page and in listings.')
</script>

<template>
  <div>
    <AdminState v-if="loading" kind="loading" />
    <AdminState v-else-if="!loaded" kind="error" :message="error || 'Profile not found.'" />

    <template v-else>
      <AdminPageHeader
        :eyebrow="typeLabel[profileType] || 'Profile'"
        :title="loaded.name"
        :description="`@${loaded.username}`"
        :back="{ to: '/business/network', label: 'Network' }"
      >
        <!-- Phones only: from sm up these are in the sidebar's page menu (layouts/business.vue). -->
        <div class="contents sm:hidden">
        <Button v-if="loaded.type !== 'organizer'" variant="outline-pill" size="pill-sm" as-child>
          <NuxtLink :to="`/business/network/${loaded.username}/bookings`"><Inbox /> Bookings</NuxtLink>
        </Button>
        <Button variant="outline-pill" size="pill-sm" as-child>
          <NuxtLink :to="`/business/network/${loaded.username}/launch`"><Rocket /> Launch</NuxtLink>
        </Button>
        <Button variant="outline-pill" size="pill-sm" as-child>
          <NuxtLink :to="`/business/network/${loaded.username}/team`"><Users /> Team</NuxtLink>
        </Button>
        <Button variant="outline-pill" size="pill-sm" as-child>
          <NuxtLink :to="`/business/network/${loaded.username}/styles`"><Palette /> Flyer styles</NuxtLink>
        </Button>
        <Button variant="outline-pill" size="pill-sm" as-child>
          <NuxtLink :to="`/business/network/${loaded.username}/website`"><Globe /> Website</NuxtLink>
        </Button>
        <Button variant="outline-pill" size="pill-sm" as-child>
          <NuxtLink :to="`/business/network/${loaded.username}/contacts`"><Contact /> Contacts</NuxtLink>
        </Button>
        <Button variant="outline-pill" size="pill-sm" as-child>
          <NuxtLink :to="`/@${loaded.username}`" target="_blank"><ExternalLink /> View page</NuxtLink>
        </Button>
        </div>
      </AdminPageHeader>

      <BusinessCityLink :username="loaded.username" class="mt-4" />

      <AdminState v-if="error" kind="error" :message="error" />

      <form novalidate @submit.prevent="save">
        <section class="mt-6 rounded-2xl border bg-card p-5 shadow-wd-card">
          <h2 class="text-eyebrow font-bold uppercase tracking-[0.3em] text-secondary">Details</h2>
          <div class="mt-4 grid gap-4 sm:grid-cols-2">
            <Field id="edit-type" label="Type">
              <Select v-model="profileType" :options="profileTypes.map(t => ({ label: t.label, value: t.value }))" />
            </Field>
            <Field id="edit-name" label="Name" :error="nameError">
              <Input v-model="form.name" />
            </Field>
            <Field id="edit-city" label="City">
              <CityCombobox v-model="form.city" placeholder="e.g. Munich" />
            </Field>
            <Field id="edit-bio" label="About" class="sm:col-span-2">
              <Textarea v-model="form.bio" placeholder="A few lines dancers will read on your page." />
            </Field>
            <Field label="Dance styles" class="sm:col-span-2">
              <DanceStylePicker v-model="form.styles" />
            </Field>
            <div v-if="profileType === 'artist'" class="sm:col-span-2 grid gap-4">
              <div>
                <p class="text-sm font-bold">Event types <span class="font-normal text-muted-foreground">(optional)</span></p>
                <p class="text-xs text-muted-foreground">So organizers can find you for a wedding, birthday or corporate event.</p>
                <div class="mt-1 flex flex-wrap gap-x-4">
                  <Checkbox
                    v-for="type in ARTIST_EVENT_TYPES"
                    :key="type"
                    :model-value="form.eventTypes.includes(type)"
                    @update:model-value="on => toggleEventType(type, !!on)"
                  >{{ ARTIST_EVENT_TYPE_LABELS[type] }}</Checkbox>
                </div>
              </div>
              <Field id="edit-service-area" label="Cities you travel to" optional :error="areaError" hint="Besides the city above. Organizers there will find you, including when they filter by that area.">
                <ul v-if="form.serviceAreas.length" class="mb-2 flex flex-wrap gap-2">
                  <li v-for="area in form.serviceAreas" :key="area.citySlug" class="inline-flex items-center gap-1 rounded-full border py-1 pl-3 pr-1 text-sm">
                    {{ area.city }}
                    <Button type="button" size="icon-sm" variant="ghost" class="size-6" :aria-label="`Remove ${area.city}`" @click="removeServiceArea(area.citySlug)"><X /></Button>
                  </li>
                </ul>
                <div class="flex flex-wrap items-start gap-2">
                  <CityCombobox v-model="newArea" placeholder="e.g. Munich" class="min-w-[12rem] flex-1 max-w-sm" />
                  <Button type="button" variant="outline-pill" size="pill-sm" :disabled="!newArea.trim()" @click="addServiceArea">Add</Button>
                </div>
              </Field>
            </div>
            <div v-if="profileType === 'promoter'" class="sm:col-span-2">
              <Checkbox v-model="form.influencer" class="items-start">
                <span class="font-bold">I’m an influencer</span>
                <span class="block text-muted-foreground">I promote events with my own posts and stories. Promo kits (flyer, caption, your tracked link and QR code) are made for you.</span>
              </Checkbox>
            </div>
          </div>
        </section>

        <section class="mt-4 rounded-2xl border bg-card p-5 shadow-wd-card">
          <h2 class="text-eyebrow font-bold uppercase tracking-[0.3em] text-secondary">Photos</h2>
          <p class="mt-1 text-sm text-muted-foreground">{{ photoHint }}</p>
          <div v-if="form.photos.length" class="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div v-for="ph in form.photos" :key="ph.url" class="rounded-xl border overflow-hidden bg-muted">
              <img loading="lazy" decoding="async" :src="sizedImage(ph.url, IMG.card)" alt="" class="aspect-square w-full object-cover">
              <div class="flex items-center justify-between gap-1 p-1.5 bg-card">
                <AdminStatus v-if="form.photo === ph.url" tone="success"><Star class="size-3" aria-hidden="true" /> Main</AdminStatus>
                <Button v-else type="button" size="sm" variant="ghost" class="h-7 px-2 text-xs" @click="form.photo = ph.url">Make main</Button>
                <Button type="button" size="icon-sm" variant="ghost" class="size-7" aria-label="Remove photo" @click="removePhoto(ph.url)"><Trash2 /></Button>
              </div>
            </div>
          </div>
          <div class="mt-4 max-w-xs">
            <ImageUpload v-model="newPhoto" folder="profiles" />
          </div>
        </section>

        <section class="mt-4 rounded-2xl border bg-card p-5 shadow-wd-card">
          <h2 class="text-eyebrow font-bold uppercase tracking-[0.3em] text-secondary">Links</h2>
          <div class="mt-4 grid gap-4 sm:grid-cols-3">
            <Field id="edit-instagram" label="Instagram" optional>
              <Input v-model="form.instagram" placeholder="@handle or link" />
            </Field>
            <Field id="edit-website" label="Website" optional>
              <Input v-model="form.website" type="url" placeholder="https://…" />
            </Field>
            <Field id="edit-facebook" label="Facebook" optional>
              <Input v-model="form.facebook" placeholder="Link" />
            </Field>
          </div>
          <div class="mt-5">
            <p class="text-sm font-bold">Other Instagram accounts</p>
            <p class="text-xs text-muted-foreground">Accounts this business used before or runs too. They aren’t shown on your page; they stop WeDance from making a second page for them.</p>
            <ul v-if="form.instagramAliases.length" class="mt-2 flex flex-wrap gap-2">
              <li v-for="a in form.instagramAliases" :key="a" class="inline-flex items-center gap-1 rounded-full border py-1 pl-3 pr-1 text-sm">
                @{{ a }}
                <Button type="button" size="sm" variant="ghost" class="h-6 px-2 text-xs" @click="makeMainInstagram(a)">Make main</Button>
                <Button type="button" size="icon-sm" variant="ghost" class="size-6" :aria-label="`Remove @${a}`" @click="form.instagramAliases = form.instagramAliases.filter(x => x !== a)"><X /></Button>
              </li>
            </ul>
            <div class="mt-2 flex flex-wrap items-start gap-2">
              <Field id="edit-ig-alias" label="Add an account" :error="aliasError" class="min-w-[12rem] flex-1 max-w-sm">
                <Input v-model="newAlias" placeholder="@old_handle or link" autocomplete="off" @keydown.enter.prevent="addAlias" />
              </Field>
              <Button type="button" variant="outline-pill" size="pill-sm" class="mt-7" :disabled="!newAlias.trim()" @click="addAlias">Add</Button>
            </div>
          </div>
        </section>

        <BusinessArtistOffer v-if="profileType === 'artist'" ref="offerForm" v-model="offer" class="mt-4" />

        <template v-if="loaded.type === 'venue'">
          <BusinessVenueDetails v-model="venue" class="mt-4" />
          <BusinessVenueRooms v-model="rooms" class="mt-4" />
          <p v-if="keptRooms.length" class="mt-2 text-sm text-muted-foreground">Kept {{ keptRooms.join(', ') }}: someone already asked to book {{ keptRooms.length === 1 ? 'it' : 'them' }}.</p>
        </template>

        <div class="mt-6 flex items-center gap-3">
          <Button type="submit" variant="pill" :loading="saving">Save changes</Button>
          <span v-if="dirty && !saving" class="text-sm text-muted-foreground">Unsaved changes</span>
          <span v-else-if="savedAt && !saving" class="inline-flex items-center gap-1 text-sm text-wd-green-700"><Check class="size-4" aria-hidden="true" /> Saved</span>
        </div>
      </form>

      <BusinessInstagram :username="loaded.username" class="mt-8" />

      <BusinessHandle :username="loaded.username" :instagram="socialOf(loaded, 'instagram')" class="mt-8" @renamed="onRenamed" />

      <BusinessDuplicates :username="loaded.username" :name="loaded.name" class="mt-8" @merged="load(true)" />

      <BusinessDeletePage v-if="loaded.isOwner" :username="loaded.username" class="mt-8" @deleted="onDeleted" />
    </template>
  </div>
</template>
