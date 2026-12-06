<script setup lang="ts">
/**
 * Delete one or several events the organiser manages. Unlike Cancel, the event
 * leaves Upcoming, Drafts, Past and Archived, and nobody is emailed.
 * The trigger stays quiet (a text button). The confirmation is where it looks destructive.
 */
import { Trash2 } from 'lucide-vue-next'

const props = defineProps<{
  ids: string[]
  /** Names, same order as ids, for the confirmation. */
  names?: string[]
  /** The text button that opens the dialog. */
  label?: string
  /** Short button for the list toolbar, which stays one line. */
  compact?: boolean
  /** Shown on hover. The dialog is where the outcome is spelled out. */
  title?: string
}>()
const emit = defineEmits<{ deleted: [result: { count: number; ids: string[] }] }>()

const { $trpc } = useNuxtApp()
const open = ref(false)
const preview = ref<{ signedUp: number } | null>(null)
const loadingPreview = ref(false)
const saving = ref(false)
const error = ref<string | null>(null)

const many = computed(() => props.ids.length > 1)
const title = computed(() => {
  if (many.value) return `Delete ${props.ids.length} events?`
  const name = props.names?.[0]?.trim()
  return name ? `Delete “${name}”?` : 'Delete this event?'
})
async function start() {
  open.value = true
  error.value = null
  preview.value = null
  loadingPreview.value = true
  try {
    const p = await $trpc.businessEvents.deletePreview.query({ ids: props.ids })
    preview.value = { signedUp: p.signedUp }
  } catch (e: any) {
    error.value = e?.message || 'Could not check who signed up.'
  } finally { loadingPreview.value = false }
}

async function submit() {
  saving.value = true
  error.value = null
  try {
    const r = await $trpc.businessEvents.delete.mutate({ ids: props.ids })
    useTrack().track('event_deleted', {
      event_id: props.ids.length === 1 ? props.ids[0] : null,
      events: r.deleted,
      bulk: props.ids.length > 1,
      signed_up: preview.value?.signedUp ?? null,
    })
    open.value = false
    emit('deleted', { count: r.deleted, ids: [...props.ids] })
  } catch (e: any) {
    error.value = e?.message || 'Could not delete it.'
  } finally { saving.value = false }
}

const who = computed(() => {
  const n = preview.value?.signedUp
  if (n == null) return ''
  if (!n) return 'Nobody has signed up, so nobody needs to be told.'
  return `${n} ${n === 1 ? 'person has' : 'people have'} signed up. They are not emailed. Cancel the event instead if you want to tell them.`
})
</script>

<template>
  <div class="inline-flex">
    <Button type="button" :variant="compact ? 'outline' : 'ghost'" :size="compact ? undefined : 'sm'" :class="compact ? 'h-7 bg-background px-1.5 text-xs text-muted-foreground' : 'text-muted-foreground'" :title="title" :disabled="!ids.length" data-testid="delete-event" @click="start">{{ label || 'Delete' }}</Button>

    <Dialog v-model:open="open">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ title }}</DialogTitle>
          <DialogDescription>
            {{ many ? 'They leave' : 'It leaves' }} Upcoming, Drafts, Past and Archived, and the public pages. This can’t be undone. Nobody is emailed.
          </DialogDescription>
        </DialogHeader>
        <p class="text-sm text-muted-foreground">
          <span v-if="loadingPreview">Checking who signed up…</span>
          <span v-else-if="preview">{{ who }}</span>
        </p>
        <AdminState v-if="error" kind="error" :message="error" />
        <div class="flex flex-wrap gap-2">
          <Button type="button" variant="destructive" size="sm" :loading="saving" :disabled="loadingPreview || (!preview && !!error)" data-testid="delete-event-confirm" @click="submit"><Trash2 /> {{ many ? `Delete ${ids.length} events` : 'Yes, delete it' }}</Button>
          <Button type="button" variant="ghost" size="sm" @click="open = false">Keep {{ many ? 'them' : 'it' }}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>
