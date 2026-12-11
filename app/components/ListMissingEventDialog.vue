<script setup lang="ts">
/**
 * "Add a missing event" on a city page (RAZ-1079). Signed out → sign in first.
 */
import { Plus } from 'lucide-vue-next'
import { Button } from '~/components/ui/button'

defineProps<{ city: string }>()
const emit = defineEmits<{ listed: [] }>()

const { isSignedIn } = useAuth()
const open = ref(false)
const signIn = ref(false)

function start() {
  if (isSignedIn.value) open.value = true
  else signIn.value = true
}
watch(isSignedIn, (s) => { if (s && signIn.value) { signIn.value = false; open.value = true } })
</script>

<template>
  <Button type="button" variant="outline-pill" size="pill-sm" data-testid="list-missing-event" @click="start">
    <Plus aria-hidden="true" /> Add a missing event
  </Button>
  <Dialog :open="open" @update:open="open = $event">
    <DialogContent class="max-h-[90dvh] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Add a missing event</DialogTitle>
        <DialogDescription>A night in {{ city }} that isn’t on WeDance yet. It shows on the city page with your first name.</DialogDescription>
      </DialogHeader>
      <ListMissingEventForm v-if="open" :city="city" lock-city @listed="emit('listed')" />
    </DialogContent>
  </Dialog>
  <SignUpModal v-model:open="signIn" action="signin" />
</template>
