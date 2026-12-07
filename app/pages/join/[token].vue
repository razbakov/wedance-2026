<script setup lang="ts">
/**
 * /join/<token> — the page an invitation email or a copied team link opens.
 * Signed out, they create an account or sign in first, then join. An email
 * invite only works for that address. Nothing is granted until they click.
 */
import { Check } from 'lucide-vue-next'

definePageMeta({ layout: 'default' })
useHead({ title: 'Join the team | WeDance', meta: [{ name: 'robots', content: 'noindex' }] })

const route = useRoute()
const { $trpc } = useNuxtApp()
const { isSignedIn } = useAuth()
const token = computed(() => String(route.params.token))

type Preview = Awaited<ReturnType<typeof $trpc.businessTeam.previewInvite.query>>
const preview = ref<Preview | null>(null)
const error = ref<string | null>(null)
const loading = ref(true)
const joining = ref(false)
const showSignIn = ref(false)

const roleLabel = (role: string) => (role === 'owner' ? 'an owner' : 'an editor')
const closed: Record<string, string> = {
  revoked: 'This invitation was cancelled.',
  expired: 'This invitation has expired. Ask for a new one.',
  used: 'This invitation was already used.',
}

async function load() {
  error.value = null
  try {
    preview.value = await $trpc.businessTeam.previewInvite.query({ token: token.value })
  } catch (e: any) {
    preview.value = null
    error.value = e?.message || 'This invitation link doesn’t work.'
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function join() {
  if (!isSignedIn.value) { showSignIn.value = true; return }
  joining.value = true
  error.value = null
  try {
    const res = await $trpc.businessTeam.acceptInvite.mutate({ token: token.value })
    await navigateTo(`/business/network/${res.username}/team`)
  } catch (e: any) {
    error.value = e?.message || 'That didn’t work.'
  } finally {
    joining.value = false
  }
}
</script>

<template>
  <div class="mx-auto max-w-md px-4 py-16">
    <p v-if="loading" class="text-sm text-muted-foreground">Loading the invitation…</p>
    <div v-else class="rounded-2xl border bg-card p-6">
      <template v-if="preview">
        <p class="text-eyebrow font-bold uppercase tracking-[0.3em] text-secondary">Team</p>
        <h1 class="mt-2 font-display text-2xl font-bold">Join {{ preview.profileName }}</h1>
        <p class="mt-2 text-sm text-muted-foreground">
          <template v-if="preview.inviterName">{{ preview.inviterName }} invited you</template>
          <template v-else>You’re invited</template>
          to join as {{ roleLabel(preview.role) }}<template v-if="preview.title"> ({{ preview.title }})</template>.
        </p>
        <p v-if="preview.state !== 'open'" class="mt-4 text-sm font-bold">{{ closed[preview.state] }}</p>
        <template v-else>
          <p v-if="error" class="mt-4 text-sm font-bold text-destructive">{{ error }}</p>
          <Button class="mt-5" variant="pill" :loading="joining" @click="join">
            <Check /> {{ isSignedIn ? 'Join the team' : 'Sign in to join' }}
          </Button>
          <p v-if="preview.kind === 'email'" class="mt-3 text-xs text-muted-foreground">This link only works for the email address it was sent to.</p>
        </template>
      </template>
      <template v-else>
        <h1 class="font-display text-2xl font-bold">Invitation</h1>
        <p class="mt-2 text-sm text-muted-foreground">{{ error || 'This invitation link doesn’t work.' }}</p>
      </template>
    </div>
    <SignUpModal v-model:open="showSignIn" action="team" />
  </div>
</template>
