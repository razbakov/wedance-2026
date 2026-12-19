<script setup lang="ts">
import { sizedImage, IMG } from '#shared/utils/image'
/**
 * /business/network/<handle>/team — who manages this profile. Owners invite by
 * email, copy an invitation link, or add someone who already has an account.
 * They also approve join requests, change roles and titles, remove people,
 * and see the history. Everyone on the team can leave (except the last owner).
 * WeDance admins can release the page: everyone leaves, so its owner can claim it.
 */
import { Check, X, LogOut, Unlink } from 'lucide-vue-next'
import { TeamPersonSchema } from '#shared/validation'
import { isTeamEmail, teamAddBlockedMessage, teamAddDecision, type TeamLookup } from '#shared/utils/teamAdd'

definePageMeta({ layout: 'business' })

const route = useRoute()
const { $trpc } = useNuxtApp()
const username = computed(() => String(route.params.username))

type Team = Awaited<ReturnType<typeof $trpc.businessTeam.team.query>>
type History = Awaited<ReturnType<typeof $trpc.businessTeam.history.query>>
type Invites = Awaited<ReturnType<typeof $trpc.businessTeam.pendingInvites.query>>
type Lookup = Awaited<ReturnType<typeof $trpc.businessTeam.lookupToAdd.query>>
const team = ref<Team | null>(null)
const history = ref<History>([])
const invites = ref<Invites>([])
const loading = ref(true)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const busy = ref<string | null>(null)

const { isAdmin } = useAuth()
const isOwner = computed(() => team.value?.myRole === 'owner')
const confirmRelease = ref(false)
const release = () => run('release', () => $trpc.businessTeam.release.mutate({ username: username.value }), 'Released. Nobody manages this page now: its owner can claim it from an invite link or the page.').then(() => { confirmRelease.value = false })
const ownerCount = computed(() => team.value?.members.filter(m => m.role === 'owner').length ?? 0)

async function load() {
  error.value = null
  try {
    team.value = await $trpc.businessTeam.team.query({ username: username.value })
    history.value = isOwner.value ? await $trpc.businessTeam.history.query({ username: username.value }) : []
    invites.value = isOwner.value ? await $trpc.businessTeam.pendingInvites.query({ username: username.value }) : []
  } catch (e: any) {
    error.value = e?.message || 'Could not load the team.'
  } finally {
    loading.value = false
  }
}
onMounted(load)
useHead(() => ({ title: `Team · ${team.value?.profile.name ?? 'Profile'} | Business | WeDance` }))

async function run(key: string, fn: () => Promise<unknown>, done: string) {
  busy.value = key
  error.value = null
  notice.value = null
  try {
    await fn()
    notice.value = done
    await load()
    return true
  } catch (e: any) {
    error.value = e?.message || 'That didn’t work.'
    return false
  } finally {
    busy.value = null
  }
}

// Per-request role choice, defaulting to what they asked for.
const joinRole = reactive<Record<string, 'owner' | 'editor'>>({})
const decide = (r: Team['requests'][number], approve: boolean) =>
  run(r.id, () => $trpc.businessTeam.decideJoin.mutate({ requestId: r.id, approve, role: joinRole[r.id] ?? r.requestedRole as any }), approve ? `${r.name} is on the team.` : `Declined ${r.name}’s request.`)

const setRole = (m: Team['members'][number], role: 'owner' | 'editor') =>
  run(m.dancerId, () => $trpc.businessTeam.setRole.mutate({ username: username.value, dancerId: m.dancerId, role }), `${m.name} is now ${role === 'owner' ? 'an owner' : 'an editor'}.`)

const confirmRemove = ref<string | null>(null)
const remove = (m: Team['members'][number]) =>
  run(m.dancerId, async () => {
    await $trpc.businessTeam.removeMember.mutate({ username: username.value, dancerId: m.dancerId })
    if (m.me) await navigateTo('/business/network')
  }, m.me ? 'You left the team.' : `${m.name} was removed.`)

const roleOptions = [{ label: 'Editor', value: 'editor' }, { label: 'Owner', value: 'owner' }]

const person = reactive({ who: '', role: 'editor' as 'owner' | 'editor' })
const { errors: personErrors, validate: validatePerson, reset: resetPerson, fieldAttrs: personAttrs } = useFormValidation(TeamPersonSchema, person)
type Suggestion = Awaited<ReturnType<typeof $trpc.businessTeam.suggestToAdd.query>>['suggestions'][number]
const lookup = ref<TeamLookup>({ state: 'idle' })
const chosen = ref<{ dancerId: string; name: string; via: 'account' | 'artist' } | null>(null)
const suggestions = ref<Suggestion[]>([])
const suggestOpen = ref(false)
const suggestActive = ref(0)
let suggestTimer: ReturnType<typeof setTimeout> | undefined
let suggestSeq = 0
let lockingSuggest = false

function applyExact(exact: Lookup) {
  if (exact.found) {
    chosen.value = { dancerId: exact.dancerId, name: exact.name, via: exact.via === 'artist' ? 'artist' : 'account' }
    lookup.value = { state: 'found', already: exact.already }
    return
  }
  chosen.value = null
  lookup.value = exact.reason === 'unclaimed'
    ? { state: 'unclaimed', page: exact.page?.username ?? person.who.replace(/^@/, '') }
    : { state: 'missing' }
}

function scheduleSuggest(q: string) {
  clearTimeout(suggestTimer)
  const mine = ++suggestSeq
  const query = q.trim()
  chosen.value = null
  suggestions.value = []
  suggestOpen.value = false
  if (query.length < 2) {
    lookup.value = { state: 'idle' }
    return
  }
  lookup.value = { state: 'loading' }
  suggestTimer = setTimeout(async () => {
    try {
      const [exact, list] = await Promise.all([
        $trpc.businessTeam.lookupToAdd.query({ username: username.value, who: query }),
        $trpc.businessTeam.suggestToAdd.query({ username: username.value, q: query }),
      ])
      if (mine !== suggestSeq) return
      suggestions.value = list.suggestions
      suggestOpen.value = list.suggestions.length > 0
      suggestActive.value = 0
      applyExact(exact)
    } catch {
      if (mine !== suggestSeq) return
      lookup.value = { state: 'missing' }
    }
  }, 300)
}

watch(() => person.who, (q) => {
  if (lockingSuggest) return
  scheduleSuggest(q)
})

const decision = computed(() => teamAddDecision(person.who, lookup.value))
const unmatchedHint = computed(() => {
  if (decision.value.message || lookup.value.state !== 'missing' || suggestions.value.length) return null
  return teamAddBlockedMessage(person.who, lookup.value)
})

function pickSuggestion(s: Suggestion) {
  lockingSuggest = true
  clearTimeout(suggestTimer)
  suggestSeq++
  if (s.found) {
    if (!isTeamEmail(person.who)) person.who = s.username ? `@${s.username}` : (s.page?.username ?? person.who)
    chosen.value = { dancerId: s.dancerId, name: s.name, via: s.via }
    lookup.value = { state: 'found', already: s.already }
  } else {
    person.who = s.page.username
    chosen.value = null
    lookup.value = { state: 'unclaimed', page: s.page.username }
  }
  suggestOpen.value = false
  nextTick(() => { lockingSuggest = false })
}

function onSuggestKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    suggestOpen.value = false
    return
  }
  if (!suggestOpen.value || !suggestions.value.length) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    suggestActive.value = (suggestActive.value + 1) % suggestions.value.length
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    suggestActive.value = (suggestActive.value - 1 + suggestions.value.length) % suggestions.value.length
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const hit = suggestions.value[suggestActive.value]
    if (hit) pickSuggestion(hit)
  }
}

function clearPerson() {
  lockingSuggest = true
  person.who = ''
  person.role = 'editor'
  lookup.value = { state: 'idle' }
  chosen.value = null
  suggestions.value = []
  suggestOpen.value = false
  resetPerson()
  nextTick(() => { lockingSuggest = false })
}

const submitPerson = async () => {
  const result = validatePerson()
  if (!result.success) return
  if (lookup.value.state === 'loading' || lookup.value.state === 'idle') {
    clearTimeout(suggestTimer)
    suggestSeq++
    try {
      applyExact(await $trpc.businessTeam.lookupToAdd.query({ username: username.value, who: result.data.who }))
    } catch (e: any) {
      error.value = e?.message || 'That didn’t work.'
      return
    }
  }
  const call = teamAddDecision(result.data.who, lookup.value)
  if (call.submit === 'add' && chosen.value) {
    const hit = chosen.value
    const ok = await run('person', () => $trpc.businessTeam.addMember.mutate({
      username: username.value, dancerId: hit.dancerId, role: result.data.role, via: hit.via,
    }), `${hit.name} is on the team.`)
    if (ok) clearPerson()
    return
  }
  if (call.submit === 'invite') {
    const ok = await run('person', () => $trpc.businessTeam.inviteByEmail.mutate({
      username: username.value, email: result.data.who, role: result.data.role,
    }), 'Invite sent. They join from the link in the email.')
    if (ok) clearPerson()
    return
  }
  error.value = teamAddBlockedMessage(result.data.who, lookup.value)
}

const activeLink = computed(() => invites.value.find(i => i.kind === 'link') ?? null)
const emailInvites = computed(() => invites.value.filter(i => i.kind !== 'link'))

const copyInviteLink = async () => {
  busy.value = 'link'
  error.value = null
  notice.value = null
  try {
    const live = activeLink.value
    const url = live?.url ?? (await $trpc.businessTeam.inviteLink.mutate({ username: username.value, role: 'editor' })).url
    try { await navigator.clipboard.writeText(url) } catch { /* the link stays on the page */ }
    notice.value = 'Invitation link copied.'
    if (!live) await load()
  } catch (e: any) {
    error.value = e?.message || 'That didn’t work.'
  } finally {
    busy.value = null
  }
}

const revokeInvite = (id: string, done = 'Invitation cancelled.') =>
  run(id, () => $trpc.businessTeam.revokeInvite.mutate({ username: username.value, inviteId: id }), done)

const titles = reactive<Record<string, string>>({})
watch(team, (t) => {
  for (const m of t?.members ?? []) {
    const el = import.meta.client ? document.getElementById(`title-${m.dancerId}`) : null
    if (el && document.activeElement === el) continue
    titles[m.dancerId] = m.title ?? ''
  }
})
function blurTarget(e: Event) {
  const el = e.target
  if (el instanceof HTMLElement) el.blur()
}
const saveTitle = (m: Team['members'][number]) => {
  const next = (titles[m.dancerId] ?? '').trim()
  if (next === (m.title ?? '')) return
  run(`title-${m.dancerId}`, () => $trpc.businessTeam.setRole.mutate({
    username: username.value, dancerId: m.dancerId, role: m.role, title: next || null,
  }), next ? `${m.name}’s title is ${next}.` : `Cleared ${m.name}’s title.`)
}
const actionLabel: Record<string, string> = { created: 'created the profile', requested: 'asked for access', approved: 'approved', rejected: 'declined', role_changed: 'changed the role of', removed: 'removed', left: 'left', merged: 'merged pages:', unmerged: 'undid a merge:', added: 'added' }
const fmt = (d: string | Date | null) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '')
</script>

<template>
  <div>
    <AdminState v-if="loading" kind="loading" />
    <AdminState v-else-if="!team" kind="error" :message="error || 'Team not found.'" />

    <template v-else>
      <AdminPageHeader
        eyebrow=""
        title="Team"
        description="Owners edit everything and manage the team. Editors edit the profile and events."
        :back="{ to: `/business/network/${team.profile.username}`, label: team.profile.name }"
      />

      <AdminState v-if="error" kind="error" :message="error" />
      <p v-if="notice" role="status" class="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-success/10 px-3 py-2 text-sm font-bold text-wd-green-700">
        <Check class="size-4" aria-hidden="true" /> {{ notice }}
      </p>

      <section v-if="team.requests.length" class="mt-6">
        <h2 class="text-eyebrow font-bold uppercase tracking-[0.3em] text-secondary">Asking to join</h2>
        <div class="mt-3 grid grid-cols-[minmax(0,1fr)] gap-2">
          <div v-for="r in team.requests" :key="r.id" class="rounded-2xl border bg-card p-4">
            <p class="text-sm font-bold">{{ r.name }}<span v-if="r.title" class="font-normal text-muted-foreground"> · {{ r.title }}</span></p>
            <p class="mt-1 rounded-xl bg-muted p-3 text-sm whitespace-pre-line">{{ r.message }}</p>
            <div class="mt-3 flex flex-wrap items-end gap-2">
              <Field :id="`role-${r.id}`" label="Role" class="w-full sm:w-72">
                <Select :model-value="joinRole[r.id] ?? r.requestedRole" :options="roleOptions" size="sm" @update:model-value="v => (joinRole[r.id] = v as any)" />
              </Field>
              <Button variant="pill" size="pill-sm" :loading="busy === r.id" @click="decide(r, true)"><Check /> Approve</Button>
              <Button variant="outline-pill" size="pill-sm" :disabled="busy === r.id" @click="decide(r, false)"><X /> Decline</Button>
            </div>
          </div>
        </div>
      </section>

      <section v-if="isOwner" class="mt-6 rounded-2xl border bg-card p-4">
        <h2 class="text-eyebrow font-bold uppercase tracking-[0.3em] text-secondary">Add someone</h2>

        <form class="mt-3" novalidate @submit.prevent="submitPerson">
          <div class="flex flex-wrap items-end gap-2">
            <Field id="add-who" label="Email or @handle" class="w-full sm:min-w-0 sm:flex-1" :error="personErrors.who">
              <div class="relative">
                <Input
                  v-model="person.who"
                  role="combobox"
                  aria-autocomplete="list"
                  :aria-expanded="suggestOpen ? 'true' : 'false'"
                  aria-controls="add-who-list"
                  :aria-activedescendant="suggestOpen ? `add-who-opt-${suggestActive}` : undefined"
                  placeholder="alex@email.com or @handle"
                  autocomplete="off"
                  v-bind="personAttrs('who', 'add-who-error')"
                  @keydown="onSuggestKey"
                  @focus="suggestOpen = suggestions.length > 0"
                  @blur="setTimeout(() => { suggestOpen = false }, 150)"
                />
                <ul
                  v-show="suggestOpen && suggestions.length"
                  id="add-who-list"
                  role="listbox"
                  class="absolute left-0 right-0 top-full z-20 mt-1 max-h-60 overflow-auto rounded-xl border bg-card py-1 shadow-md"
                >
                  <li
                    v-for="(s, i) in suggestions"
                    :id="`add-who-opt-${i}`"
                    :key="s.found ? s.dancerId : s.page.username"
                    role="option"
                    :aria-selected="i === suggestActive"
                    class="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm"
                    :class="i === suggestActive ? 'bg-muted' : ''"
                    @mousedown.prevent="pickSuggestion(s)"
                    @mouseenter="suggestActive = i"
                  >
                    <img loading="lazy" decoding="async" v-if="s.found && s.photo" :src="sizedImage(s.photo, IMG.avatar)" alt="" class="size-7 rounded-full object-cover">
                    <span class="min-w-0">
                      <span class="font-bold">{{ s.found ? s.name : s.page.name }}</span>
                      <span v-if="s.found && s.username" class="text-muted-foreground"> @{{ s.username }}</span>
                      <span v-if="s.page" class="text-muted-foreground"> · @{{ s.page.username }}</span>
                      <span v-if="s.found && s.already" class="text-muted-foreground"> · Already on the team</span>
                      <span v-else-if="!s.found" class="text-muted-foreground"> · No account yet</span>
                    </span>
                  </li>
                </ul>
              </div>
            </Field>
            <Field id="add-role" label="Role" class="w-full sm:w-36">
              <Select v-model="person.role" :options="roleOptions" size="sm" />
            </Field>
            <Button type="submit" variant="pill" size="pill-sm" class="w-full sm:w-auto" :disabled="!decision.enabled" :loading="busy === 'person'">{{ decision.label }}</Button>
          </div>
          <p v-if="decision.message || unmatchedHint" class="mt-2 text-sm text-muted-foreground">{{ decision.message || unmatchedHint }}</p>
        </form>

        <div class="mt-4 border-t pt-4">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
            <p class="text-sm text-muted-foreground">Editor access, expires in 14 days</p>
            <Button type="button" variant="outline-pill" size="pill-sm" :loading="busy === 'link'" @click="copyInviteLink">Copy link</Button>
          </div>
          <div v-if="activeLink" class="mt-3 grid gap-2 rounded-xl border px-3 py-2 text-sm sm:flex sm:flex-wrap sm:items-center sm:gap-x-3">
            <a :href="activeLink.url" class="min-w-0 truncate font-mono text-xs underline sm:flex-1">{{ activeLink.url }}</a>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span class="text-muted-foreground">{{ activeLink.role === 'editor' ? 'Editor' : 'Owner' }} · until {{ fmt(activeLink.expiresAt) }}</span>
              <Button type="button" variant="ghost" size="sm" :loading="busy === activeLink.id" @click="revokeInvite(activeLink.id, 'Invitation link cancelled.')">Cancel link</Button>
            </div>
          </div>
        </div>

        <ul v-if="emailInvites.length" class="mt-4 grid gap-2">
          <li v-for="inv in emailInvites" :key="inv.id" class="flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm">
            <span class="font-bold">{{ inv.email }}</span>
            <span class="text-muted-foreground">{{ inv.role }} · until {{ fmt(inv.expiresAt) }}</span>
            <Button variant="ghost" size="sm" :loading="busy === inv.id" @click="revokeInvite(inv.id)">Cancel invite</Button>
          </li>
        </ul>
      </section>

      <section class="mt-6">
        <h2 class="text-eyebrow font-bold uppercase tracking-[0.3em] text-secondary">Members</h2>
        <p v-if="!team.members.length" class="mt-3 rounded-2xl border bg-card p-4 text-sm text-muted-foreground">Nobody manages this page. Its owner can claim it from an organizer’s invite link or “Is this you? Claim this page” on <NuxtLink :to="`/@${team.profile.username}`" class="font-bold text-foreground hover:underline">/@{{ team.profile.username }}</NuxtLink>.</p>
        <div class="mt-3 grid grid-cols-[minmax(0,1fr)] gap-2">
          <div v-for="m in team.members" :key="m.dancerId" class="flex flex-col gap-3 rounded-2xl border bg-card p-4 sm:flex-row sm:flex-wrap sm:items-center">
            <div class="flex min-w-0 flex-1 items-center gap-3">
            <img loading="lazy" decoding="async" v-if="m.photo" :src="sizedImage(m.photo, IMG.avatar)" alt="" class="size-10 shrink-0 rounded-full object-cover">
            <div v-else class="size-10 shrink-0 rounded-full bg-muted" />
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-bold">{{ m.name }}<span v-if="m.me" class="font-normal text-muted-foreground"> (you)</span></p>
              <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <AdminStatus :tone="m.role === 'owner' ? 'accent' : 'neutral'">{{ m.role }}</AdminStatus>
                <Input
                  v-if="isOwner"
                  :id="`title-${m.dancerId}`"
                  v-model="titles[m.dancerId]"
                  placeholder="Title"
                  aria-label="Title"
                  class="h-7 w-28"
                  @blur="saveTitle(m)"
                  @keydown.enter.prevent="blurTarget"
                />
                <span v-else-if="m.title">{{ m.title }}</span>
                <span>· since {{ fmt(m.since) }}</span>
              </div>
            </div>
            </div>
            <div class="flex flex-wrap gap-2">
              <template v-if="isOwner && !m.me">
                <Button v-if="m.role === 'editor'" variant="ghost" size="sm" :loading="busy === m.dancerId" @click="setRole(m, 'owner')">Make owner</Button>
                <Button v-else variant="ghost" size="sm" :loading="busy === m.dancerId" :disabled="ownerCount <= 1" @click="setRole(m, 'editor')">Make editor</Button>
              </template>
              <template v-if="(isOwner || m.me) && !(m.role === 'owner' && ownerCount <= 1)">
                <Button v-if="confirmRemove !== m.dancerId" variant="ghost" size="sm" @click="confirmRemove = m.dancerId">
                  <LogOut v-if="m.me" /> {{ m.me ? 'Leave' : 'Remove' }}
                </Button>
                <template v-else>
                  <Button variant="destructive" size="sm" :loading="busy === m.dancerId" @click="remove(m)">{{ m.me ? 'Yes, leave' : `Yes, remove ${m.name}` }}</Button>
                  <Button variant="ghost" size="sm" @click="confirmRemove = null">Cancel</Button>
                </template>
              </template>
            </div>
          </div>
        </div>
        <p v-if="ownerCount === 1 && team.members.some(m => m.me && m.role === 'owner')" class="mt-2 text-xs text-muted-foreground">You’re the only owner. Make someone else owner before you leave.</p>
        <p v-if="!isOwner" class="mt-3 text-xs text-muted-foreground">
          To join a page you don’t run, open <span class="font-mono">/@{{ team.profile.username }}</span> and choose “Join the team”. An owner approves it.
        </p>
      </section>

      <!-- WeDance admins: hand the page back to its owner -->
      <section v-if="isAdmin && team.members.length" class="mt-8 rounded-2xl border border-dashed bg-card p-4">
        <h2 class="flex items-center gap-1.5 text-sm font-bold"><Unlink class="size-4 text-muted-foreground" aria-hidden="true" /> Release this page</h2>
        <p class="mt-1 text-xs text-muted-foreground">Admin only. Everyone above leaves the team, so {{ team.profile.name }} can take the page over from an organizer’s invite link or “Is this you? Claim this page”. The page’s details stay. You can still edit it as an admin.</p>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <Button v-if="!confirmRelease" type="button" variant="outline-pill" size="pill-sm" @click="confirmRelease = true"><Unlink /> Release page</Button>
          <template v-else>
            <span class="text-sm font-bold">Remove all {{ team.members.length }} from the team?</span>
            <Button type="button" variant="destructive" size="sm" :disabled="busy === 'release'" @click="release">{{ busy === 'release' ? 'Releasing…' : 'Yes, release' }}</Button>
            <Button type="button" variant="ghost" size="sm" @click="confirmRelease = false">Cancel</Button>
          </template>
        </div>
      </section>

      <section v-if="isOwner && history.length" class="mt-8">
        <h2 class="text-eyebrow font-bold uppercase tracking-[0.3em] text-secondary">History</h2>
        <ul class="mt-3 grid gap-1 text-sm">
          <li v-for="h in history" :key="h.id" class="text-muted-foreground">
            <span class="tabular-nums">{{ fmt(h.createdAt) }}</span> ·
            <span class="text-foreground">{{ h.actorName || 'WeDance' }}</span>
            {{ actionLabel[h.action] || h.action }}
            <template v-if="h.subjectName && h.subjectName !== h.actorName"> <span class="text-foreground">{{ h.subjectName }}</span></template>
            <template v-else-if="h.subjectName && h.action === 'removed'"> themselves</template>
            <template v-if="h.role"> ({{ h.role }}<template v-if="h.note && h.action !== 'role_changed'">, {{ h.note }}</template>)</template>
            <template v-else-if="h.note && (h.action === 'merged' || h.action === 'unmerged')"> {{ h.note }}</template>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>
