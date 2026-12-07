<script setup lang="ts">
import { sizedImage, IMG } from '#shared/utils/image'
/**
 * /business/network/<handle>/team — who manages this profile. Owners invite by
 * email, copy an invitation link, or add someone who already has an account.
 * They also approve join requests, change roles and titles, remove people,
 * and see the history. Everyone on the team can leave (except the last owner).
 * WeDance admins can release the page: everyone leaves, so its owner can claim it.
 */
import { Check, X, LogOut, Unlink, Mail, Link2, UserPlus } from 'lucide-vue-next'
import { TeamAddSchema, TeamInviteSchema, TeamLinkSchema } from '#shared/validation'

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

const roleOptions = [{ label: 'Owner — edits and manages the team', value: 'owner' }, { label: 'Editor — edits the profile and events', value: 'editor' }]

const invite = reactive({ email: '', role: 'editor' as 'owner' | 'editor', title: '' })
const linkForm = reactive({ role: 'editor' as 'owner' | 'editor', title: '' })
const add = reactive({ who: '', role: 'editor' as 'owner' | 'editor', title: '' })
const { errors: inviteErrors, validate: validateInvite, reset: resetInvite, fieldAttrs: inviteAttrs } = useFormValidation(TeamInviteSchema, invite)
const { errors: linkErrors, validate: validateLink, fieldAttrs: linkAttrs } = useFormValidation(TeamLinkSchema, linkForm)
const { errors: addErrors, validate: validateAdd, reset: resetAdd, fieldAttrs: addAttrs } = useFormValidation(TeamAddSchema, add)
const found = ref<Lookup | null>(null)

const sendInvite = async () => {
  const result = validateInvite()
  if (!result.success) return
  const ok = await run('invite', () => $trpc.businessTeam.inviteByEmail.mutate({
    username: username.value, email: result.data.email, role: result.data.role, title: result.data.title ?? null,
  }), 'Invite sent. They join from the link in the email.')
  if (!ok) return
  invite.email = ''
  invite.title = ''
  resetInvite()
}

const copyInviteLink = async () => {
  const result = validateLink()
  if (!result.success) return
  busy.value = 'link'
  error.value = null
  notice.value = null
  try {
    const res = await $trpc.businessTeam.inviteLink.mutate({
      username: username.value, role: result.data.role, title: result.data.title ?? null,
    })
    await navigator.clipboard.writeText(res.url)
    notice.value = 'Invitation link copied. Anyone with it can join until you cancel it.'
    await load()
  } catch (e: any) {
    error.value = e?.message || 'That didn’t work.'
  } finally {
    busy.value = null
  }
}

const revokeInvite = (id: string) =>
  run(id, () => $trpc.businessTeam.revokeInvite.mutate({ username: username.value, inviteId: id }), 'Invitation cancelled.')

const findPerson = async () => {
  const result = validateAdd()
  if (!result.success) return
  busy.value = 'find'
  error.value = null
  notice.value = null
  found.value = null
  try {
    found.value = await $trpc.businessTeam.lookupToAdd.query({ username: username.value, who: result.data.who })
  } catch (e: any) {
    error.value = e?.message || 'That didn’t work.'
  } finally {
    busy.value = null
  }
}

const addFound = async () => {
  const hit = found.value
  const result = validateAdd()
  if (!hit?.found || hit.already || !result.success) return
  const ok = await run('add', () => $trpc.businessTeam.addMember.mutate({
    username: username.value, dancerId: hit.dancerId, role: result.data.role, title: result.data.title ?? null, via: hit.via,
  }), `${hit.name} is on the team.`)
  if (!ok) return
  found.value = null
  add.who = ''
  add.title = ''
  resetAdd()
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
        :eyebrow="team.profile.name"
        title="Team"
        description="Owners edit everything, manage the team, and can invite someone or add them directly. Editors edit the profile and events."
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
        <p class="mt-2 text-sm text-muted-foreground">Invite them by email or a link, or add someone who already has a WeDance account. They don’t have to ask and wait.</p>

        <form class="mt-4 grid gap-3" novalidate @submit.prevent="findPerson">
          <h3 class="flex items-center gap-1.5 text-sm font-bold"><UserPlus class="size-4" aria-hidden="true" /> Add to team</h3>
          <div class="flex flex-wrap items-start gap-2">
            <Field id="add-who" label="Email or @handle" class="w-full sm:w-72" :error="addErrors.who">
              <Input v-model="add.who" placeholder="alex@email.com or @handle" v-bind="addAttrs('who', 'add-who-error')" />
            </Field>
            <Field id="add-role" label="Role" class="w-full sm:w-72">
              <Select v-model="add.role" :options="roleOptions" size="sm" />
            </Field>
            <Field id="add-title" label="Title (optional)" class="w-full sm:w-48" :error="addErrors.title">
              <Input v-model="add.title" placeholder="Promoter" v-bind="addAttrs('title', 'add-title-error')" />
            </Field>
            <Button type="submit" variant="outline-pill" size="pill-sm" :loading="busy === 'find'">Find</Button>
          </div>
          <div v-if="found?.found" class="flex flex-wrap items-center gap-2 rounded-xl bg-muted p-3 text-sm">
            <span class="font-bold">{{ found.name }}</span>
            <span v-if="found.username" class="text-muted-foreground">@{{ found.username }}</span>
            <span v-if="found.page" class="text-muted-foreground">· runs @{{ found.page.username }}</span>
            <span v-if="found.already" class="text-muted-foreground">Already on the team.</span>
            <Button v-else type="button" variant="pill" size="pill-sm" :loading="busy === 'add'" @click="addFound">Add to team</Button>
          </div>
          <p v-else-if="found && !found.found" class="text-sm text-muted-foreground">
            <template v-if="found.reason === 'unclaimed'">@{{ found.page?.username }} has no account yet. Send them an email invite below.</template>
            <template v-else>No one on WeDance with that email or @handle. Send an email invite below.</template>
          </p>
        </form>

        <form class="mt-6 grid gap-3 border-t pt-4" novalidate @submit.prevent="sendInvite">
          <h3 class="flex items-center gap-1.5 text-sm font-bold"><Mail class="size-4" aria-hidden="true" /> Invite by email</h3>
          <div class="flex flex-wrap items-start gap-2">
            <Field id="invite-email" label="Email" class="w-full sm:w-72" :error="inviteErrors.email">
              <Input v-model="invite.email" type="email" placeholder="alex@email.com" v-bind="inviteAttrs('email', 'invite-email-error')" />
            </Field>
            <Field id="invite-role" label="Role" class="w-full sm:w-72">
              <Select v-model="invite.role" :options="roleOptions" size="sm" />
            </Field>
            <Field id="invite-title" label="Title (optional)" class="w-full sm:w-48" :error="inviteErrors.title">
              <Input v-model="invite.title" placeholder="Door" v-bind="inviteAttrs('title', 'invite-title-error')" />
            </Field>
            <Button type="submit" variant="pill" size="pill-sm" :loading="busy === 'invite'">Send invite</Button>
          </div>
        </form>

        <form class="mt-6 grid gap-3 border-t pt-4" novalidate @submit.prevent="copyInviteLink">
          <h3 class="flex items-center gap-1.5 text-sm font-bold"><Link2 class="size-4" aria-hidden="true" /> Invitation link</h3>
          <p class="text-sm text-muted-foreground">Anyone with the link can join as the role you pick, for 14 days. Cancel it here when you want it to stop.</p>
          <div class="flex flex-wrap items-start gap-2">
            <Field id="link-role" label="Role" class="w-full sm:w-72">
              <Select v-model="linkForm.role" :options="roleOptions" size="sm" />
            </Field>
            <Field id="link-title" label="Title (optional)" class="w-full sm:w-48" :error="linkErrors.title">
              <Input v-model="linkForm.title" placeholder="Teacher" v-bind="linkAttrs('title', 'link-title-error')" />
            </Field>
            <Button type="submit" variant="outline-pill" size="pill-sm" :loading="busy === 'link'">Copy invitation link</Button>
          </div>
        </form>

        <ul v-if="invites.length" class="mt-4 grid gap-2">
          <li v-for="inv in invites" :key="inv.id" class="flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm">
            <span class="font-bold">{{ inv.kind === 'link' ? 'Invitation link' : inv.email }}</span>
            <span class="text-muted-foreground">{{ inv.role }}<template v-if="inv.title"> · {{ inv.title }}</template> · until {{ fmt(inv.expiresAt) }}</span>
            <a :href="inv.url" class="font-bold underline">Open</a>
            <Button variant="ghost" size="sm" :loading="busy === inv.id" @click="revokeInvite(inv.id)">Cancel</Button>
          </li>
        </ul>
      </section>

      <section class="mt-6">
        <h2 class="text-eyebrow font-bold uppercase tracking-[0.3em] text-secondary">Members</h2>
        <p v-if="!team.members.length" class="mt-3 rounded-2xl border bg-card p-4 text-sm text-muted-foreground">Nobody manages this page. Its owner can claim it from an organizer’s invite link or “Is this you? Claim this page” on <NuxtLink :to="`/@${team.profile.username}`" class="font-bold text-foreground hover:underline">/@{{ team.profile.username }}</NuxtLink>.</p>
        <div class="mt-3 grid grid-cols-[minmax(0,1fr)] gap-2">
          <div v-for="m in team.members" :key="m.dancerId" class="flex flex-wrap items-center gap-3 rounded-2xl border bg-card p-4">
            <img v-if="m.photo" :src="sizedImage(m.photo, IMG.avatar)" alt="" class="size-10 rounded-full object-cover">
            <div v-else class="size-10 rounded-full bg-muted" />
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-bold">{{ m.name }}<span v-if="m.me" class="font-normal text-muted-foreground"> (you)</span></p>
              <p class="text-xs text-muted-foreground">
                <AdminStatus :tone="m.role === 'owner' ? 'accent' : 'neutral'">{{ m.role }}</AdminStatus>
                <span v-if="m.title" class="ml-1">{{ m.title }}</span>
                <span class="ml-1">· since {{ fmt(m.since) }}</span>
              </p>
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
