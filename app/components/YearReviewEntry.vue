<script setup lang="ts">
/**
 * Where dancers find "Your year in dance" (RAZ-966): in My plan, not the main
 * navigation. All year it's a quiet link under "Your festivals"; around the turn of
 * the year (December, January) it's one dismissible line above the time tabs.
 */
import { ArrowRight, PartyPopper, X } from 'lucide-vue-next'
import { isYearTurn, lookBackYear } from '#shared/utils/yearReview'

const props = defineProps<{
  /** banner = the turn-of-the-year line above the tabs; link = the quiet line. */
  variant: 'banner' | 'link'
}>()

const emit = defineEmits<{ dismiss: [] }>()

const now = new Date()
const year = lookBackYear(now)

const { track } = useTrack()
function opened() {
  track('year_review_entry_clicked', { variant: props.variant, year, year_turn: isYearTurn(now) })
}
</script>

<template>
  <div v-if="variant === 'banner'" class="flex items-center gap-2 font-sans" data-testid="year-review-entry">
    <NuxtLink to="/my-year" class="min-w-0 flex-1 text-sm font-bold text-primary hover:underline" @click="opened">
      <PartyPopper class="mr-1 inline size-4 align-text-bottom" aria-hidden="true" />
      Your {{ year }} in dance, ready to post
    </NuxtLink>
    <button type="button" class="shrink-0 text-muted-foreground hover:text-foreground" aria-label="Hide your year in dance" @click="emit('dismiss')">
      <X class="size-4" aria-hidden="true" />
    </button>
  </div>
  <NuxtLink
    v-else
    to="/my-year"
    class="inline-flex items-center gap-1.5 text-sm font-bold text-primary hover:underline font-sans"
    data-testid="year-review-entry"
    @click="opened"
  >
    <PartyPopper class="size-4" aria-hidden="true" />
    Your {{ year }} in dance so far
    <ArrowRight class="size-4" aria-hidden="true" />
  </NuxtLink>
</template>
