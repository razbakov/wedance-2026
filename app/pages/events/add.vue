<script setup lang="ts">
/**
 * List a night that isn't on WeDance yet (RAZ-1079). Same form as the city page.
 * Query: city, organizer, venue, date, time, ticket.
 */
const route = useRoute()
const q = (key: string) => typeof route.query[key] === 'string' ? route.query[key] as string : ''

useHead({ title: 'Add a missing event' })
</script>

<template>
  <main class="mx-auto max-w-lg px-4 py-10 font-sans">
    <p class="text-xs uppercase tracking-[0.3em] text-secondary">WeDance</p>
    <h1 class="mt-2 font-display text-3xl text-foreground">Add a missing event</h1>
    <p class="mt-2 text-sm text-muted-foreground">
      A dance night that isn’t listed yet. It shows on the city page. The organiser and the venue can claim their pages later.
    </p>
    <div class="mt-6">
      <ListMissingEventForm
        :city="q('city')"
        :organizer="q('organizer')"
        :venue="q('venue')"
        :date="q('date')"
        :start-time="q('time')"
        :ticket-url="q('ticket')"
        :name="q('name')"
      />
    </div>
  </main>
</template>
