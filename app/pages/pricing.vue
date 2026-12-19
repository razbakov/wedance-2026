<script setup lang="ts">
/**
 * Public pricing (RAZ-1103).
 * Paid plans have no Stripe checkout yet — only the old Network price does —
 * so those actions are a waitlist email, not a purchase.
 * Copy: shared/i18n/en/pricing.ts. In-product upgrade prompts are not on this page.
 */
import { Check } from 'lucide-vue-next'
import type { BadgeVariants } from '~/components/ui/badge'
import type { BillingPeriod, PlanId, RoleId } from '#shared/i18n/en/pricing'
import {
  calculatorView,
  exampleCells,
  planBadge,
  planHighlighted,
  planPriceLine,
  planSupport,
  planTrial,
  pricesIncludeVat,
  pricingActions,
  pricingCopy,
  withVat,
} from '#shared/i18n/en/pricing'

definePageMeta({ layout: false })

const role = ref<RoleId>('organizer')
const billing = ref<BillingPeriod>('monthly')
const ticketPrice = ref('30')

const roleNote = computed(() => pricingCopy.roles.find(r => r.id === role.value)!.note)
const billingLead = computed(() => billing.value === 'yearly' ? pricingCopy.billing.yearlyNote : pricingCopy.billing.monthlyNote)
const quote = computed(() => calculatorView(ticketPrice.value))

useHead({
  title: pricingCopy.meta.title,
  meta: [{ name: 'description', content: withVat(pricingCopy.meta.description) }],
})

function trackCta(kind: string) {
  useTrack().track('organizer_cta_click', { surface: 'pricing', kind })
}

function badgeVariant(label: string): BadgeVariants['variant'] {
  if (label === pricingCopy.plans.free.badge.label || label === pricingActions.pro.status) return 'outline'
  return 'default'
}
</script>

<template>
  <div class="min-h-screen bg-background text-foreground font-display">
    <SiteHeader />
    <main>
      <section class="max-w-6xl mx-auto px-4 pt-14 pb-8">
        <p class="text-sm tracking-widest uppercase mb-3 text-secondary">{{ pricingCopy.hero.eyebrow }}</p>
        <h1 class="text-5xl sm:text-6xl leading-[0.95] text-foreground max-w-3xl">
          {{ pricingCopy.hero.headline }}
        </h1>
        <p class="mt-6 text-base sm:text-lg leading-relaxed max-w-xl text-muted-foreground font-sans">
          {{ pricingCopy.hero.subhead }}
        </p>
        <Button as-child variant="cta" size="lg" class="mt-8 h-auto min-h-11 whitespace-normal px-7 py-3">
          <NuxtLink :to="pricingActions.free.href" @click="trackCta('hero')">{{ pricingActions.free.label }}</NuxtLink>
        </Button>
      </section>

      <section class="max-w-6xl mx-auto px-4 pb-8" aria-label="Plans">
        <div class="rounded-lg border bg-card p-4 sm:p-6">
          <Tabs v-model="role">
            <TabsList class="h-auto flex-wrap justify-start" aria-label="Who you are">
              <TabsTrigger v-for="r in pricingCopy.roles" :key="r.id" :value="r.id">{{ r.label }}</TabsTrigger>
            </TabsList>
          </Tabs>
          <p class="mt-3 text-sm text-muted-foreground font-sans" aria-live="polite">{{ roleNote }}</p>

          <div class="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div class="flex flex-wrap gap-2" role="group" :aria-label="pricingCopy.billing.label">
              <Button
                type="button"
                size="pill-sm"
                :variant="billing === 'monthly' ? 'pill' : 'outline-pill'"
                :aria-pressed="billing === 'monthly'"
                @click="billing = 'monthly'"
              >{{ pricingCopy.billing.monthly }}</Button>
              <Button
                type="button"
                size="pill-sm"
                :variant="billing === 'yearly' ? 'pill' : 'outline-pill'"
                :aria-pressed="billing === 'yearly'"
                @click="billing = 'yearly'"
              >{{ pricingCopy.billing.yearly }}</Button>
            </div>
            <p class="text-sm text-muted-foreground font-sans max-w-md">{{ billingLead }} {{ pricesIncludeVat }}</p>
          </div>
        </div>

        <div class="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <article
            v-for="id in (['free', 'pro', 'venue', 'creator'] as PlanId[])"
            :key="id"
            :aria-labelledby="`plan-${id}`"
            class="flex"
          >
            <Card
              class="flex flex-1 flex-col"
              :class="planHighlighted(role, id) ? 'border-primary ring-2 ring-primary/25' : ''"
            >
              <CardHeader class="gap-2">
                <div class="flex flex-wrap items-center gap-2 min-h-6">
                  <Badge v-if="planBadge(id, role)" :variant="badgeVariant(planBadge(id, role)!)">{{ planBadge(id, role) }}</Badge>
                  <p v-else-if="planSupport(id, role)" class="text-xs font-sans text-muted-foreground">{{ planSupport(id, role) }}</p>
                </div>
                <h3 :id="`plan-${id}`" class="text-2xl leading-tight">{{ pricingCopy.plans[id].name }}</h3>
                <p class="text-3xl leading-none">{{ planPriceLine(id, billing) }}</p>
                <p v-if="planTrial(id)" class="text-sm text-muted-foreground font-sans">{{ planTrial(id) }}</p>
              </CardHeader>
              <CardContent class="flex-1 space-y-4">
                <div>
                  <p class="text-xs uppercase tracking-wider text-secondary font-sans">{{ pricingCopy.whoLabel }}</p>
                  <p class="text-sm font-sans">{{ pricingCopy.plans[id].who }}</p>
                </div>
                <ul class="space-y-2">
                  <li v-for="bullet in pricingCopy.plans[id].bullets" :key="bullet" class="flex items-start gap-2 text-sm font-sans">
                    <Check class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                    <span>{{ bullet }}</span>
                  </li>
                </ul>
              </CardContent>
              <CardFooter class="flex-col items-stretch gap-2">
                <template v-if="id === 'free'">
                  <Button as-child variant="cta" class="h-auto min-h-11 w-full whitespace-normal px-3 text-center text-xs tracking-normal">
                    <NuxtLink :to="pricingActions.free.href" @click="trackCta('free')">{{ pricingActions.free.label }}</NuxtLink>
                  </Button>
                </template>
                <template v-else>
                  <Badge variant="outline" class="w-fit">{{ pricingActions[id].status }}</Badge>
                  <Button v-if="planHighlighted(role, id)" as-child variant="soft" class="h-auto min-h-11 whitespace-normal">
                    <a :href="pricingActions[id].href" @click="trackCta(id)">
                      {{ pricingActions[id].label }}
                      <span class="sr-only"> for {{ pricingCopy.plans[id].name }}</span>
                    </a>
                  </Button>
                  <a
                    v-else
                    :href="pricingActions[id].href"
                    class="text-sm font-bold text-secondary font-sans underline-offset-4 hover:underline"
                    @click="trackCta(id)"
                  >
                    {{ pricingActions[id].label }}
                    <span class="sr-only"> for {{ pricingCopy.plans[id].name }}</span>
                  </a>
                </template>
              </CardFooter>
            </Card>
          </article>
        </div>
      </section>

      <section class="max-w-6xl mx-auto px-4 pb-12" :aria-labelledby="'event-pass-title'">
        <article aria-labelledby="event-pass-title" class="rounded-lg border bg-card p-6 sm:p-8">
          <h2 id="event-pass-title" class="text-3xl leading-tight">{{ pricingCopy.eventPass.headline }}</h2>
          <p class="mt-2 text-sm text-muted-foreground font-sans">{{ pricingCopy.eventPass.price }} · {{ pricingCopy.eventPass.who }}</p>
          <p class="mt-4 max-w-3xl text-sm sm:text-base text-muted-foreground font-sans">{{ pricingCopy.eventPass.body }}</p>
          <div class="mt-6 flex flex-col items-start gap-2">
            <Badge variant="outline">{{ pricingActions['event-pass'].status }}</Badge>
            <a
              :href="pricingActions['event-pass'].href"
              class="text-sm font-bold text-secondary font-sans underline-offset-4 hover:underline"
              @click="trackCta('event-pass')"
            >
              {{ pricingActions['event-pass'].label }}
              <span class="sr-only"> for {{ pricingCopy.eventPass.name }}</span>
            </a>
          </div>
        </article>
      </section>

      <section id="ticketing" class="max-w-6xl mx-auto px-4 pb-12 scroll-mt-20">
        <h2 class="text-3xl sm:text-4xl leading-tight">{{ pricingCopy.ticketing.heading }}</h2>
        <p class="mt-3 text-base font-sans">{{ pricingCopy.ticketing.free }}</p>
        <p class="mt-4 text-sm font-sans text-muted-foreground">{{ pricingCopy.ticketing.onPaid }}</p>
        <ul class="mt-2 list-disc space-y-1 pl-5 text-sm font-sans">
          <li v-for="rate in pricingCopy.ticketing.rates" :key="rate">{{ rate }}</li>
        </ul>
        <p class="mt-4 max-w-3xl text-sm text-muted-foreground font-sans">{{ pricingCopy.ticketing.qualification }}</p>
        <p class="mt-3 max-w-3xl text-sm text-muted-foreground font-sans">{{ pricingCopy.ticketing.how }}</p>

        <div class="mt-8 grid gap-6 lg:grid-cols-2">
          <div v-for="example in pricingCopy.ticketing.examples" :key="example.id" class="rounded-lg border bg-card p-4 sm:p-5">
            <h3 class="text-xl leading-tight">{{ example.title }}</h3>
            <p class="mt-1 text-sm text-muted-foreground font-sans">{{ example.note }}</p>
            <div class="mt-4 overflow-x-auto">
              <table class="w-full text-left text-sm font-sans">
                <caption class="sr-only">{{ example.title }}</caption>
                <thead>
                  <tr class="border-b text-xs uppercase tracking-wider text-secondary">
                    <th class="py-2 pr-3 font-bold" scope="col" />
                    <th v-for="col in pricingCopy.ticketing.columns" :key="col" class="py-2 pr-3 font-bold" scope="col">{{ col }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in example.rows" :key="row.key" class="border-b border-border/70" :class="row.key === 'charged' ? 'font-bold text-foreground' : 'text-muted-foreground'">
                    <th class="py-2 pr-3 font-medium text-foreground" scope="row">{{ row.label }}</th>
                    <td v-for="(cell, i) in exampleCells(example.price)[row.key]" :key="i" class="py-2 pr-3">{{ cell }}</td>
                  </tr>
                  <tr class="font-bold">
                    <th class="py-2 pr-3" scope="row">{{ pricingCopy.ticketing.savedLabel }}</th>
                    <td class="py-2" colspan="2">{{ exampleCells(example.price).saved }} {{ pricingCopy.ticketing.perTicket }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p class="mt-3 text-sm font-sans">{{ example.cover }}</p>
          </div>
        </div>
        <p class="mt-4 text-xs text-muted-foreground font-sans">{{ pricingCopy.ticketing.examplesNote }}</p>

        <div class="mt-8 rounded-lg border bg-card p-4 sm:p-6" role="group" aria-label="Ticket fee calculator">
          <div class="max-w-xs">
            <Field id="ticket-price" :label="pricingCopy.calculator.input">
              <Input v-model="ticketPrice" inputmode="decimal" autocomplete="off" />
            </Field>
          </div>
          <dl class="mt-5 grid gap-3 sm:grid-cols-2 font-sans text-sm" aria-live="polite">
            <div>
              <dt class="text-xs uppercase tracking-wider text-secondary">{{ pricingCopy.calculator.priceLabel }}</dt>
              <dd class="mt-1 text-base font-bold">{{ quote.price }}</dd>
            </div>
            <div>
              <dt class="text-xs uppercase tracking-wider text-secondary">{{ pricingCopy.calculator.saved }}</dt>
              <dd class="mt-1 text-base font-bold">{{ quote.saved }}</dd>
            </div>
            <div>
              <dt class="text-xs uppercase tracking-wider text-secondary">{{ pricingCopy.calculator.standardFee }}</dt>
              <dd class="mt-1">{{ quote.standard }}</dd>
            </div>
            <div>
              <dt class="text-xs uppercase tracking-wider text-secondary">{{ pricingCopy.calculator.proFee }}</dt>
              <dd class="mt-1">{{ quote.pro }}</dd>
            </div>
            <div v-if="quote.breakEven" class="sm:col-span-2">
              <dt class="text-xs uppercase tracking-wider text-secondary">{{ pricingCopy.calculator.breakEven }}</dt>
              <dd class="mt-1">{{ quote.breakEven }}</dd>
            </div>
          </dl>
        </div>
      </section>

      <section class="max-w-6xl mx-auto px-4 pb-12">
        <article aria-labelledby="founding-title" class="rounded-lg border-2 border-primary/40 bg-primary/5 p-6 sm:p-8">
          <h2 id="founding-title" class="text-3xl leading-tight">{{ pricingCopy.founding.headline }}</h2>
          <p class="mt-2 text-2xl">{{ pricingCopy.founding.price }}</p>
          <p class="mt-4 max-w-3xl text-sm sm:text-base font-sans">{{ pricingCopy.founding.body }}</p>
          <ul class="mt-4 list-disc space-y-1 pl-5 text-sm text-muted-foreground font-sans">
            <li v-for="line in pricingCopy.founding.fine" :key="line">{{ line }}</li>
          </ul>
          <div class="mt-6 flex flex-col items-start gap-2">
            <Badge variant="outline">{{ pricingActions.founding.status }}</Badge>
            <a
              :href="pricingActions.founding.href"
              class="text-sm font-bold text-secondary font-sans underline-offset-4 hover:underline"
              @click="trackCta('founding')"
            >
              {{ pricingActions.founding.label }}
              <span class="sr-only"> for {{ pricingCopy.founding.headline }}</span>
            </a>
          </div>
        </article>
      </section>

      <section class="max-w-6xl mx-auto px-4 pb-12" :aria-labelledby="'trust-title'">
        <h2 id="trust-title" class="text-3xl leading-tight">{{ pricingCopy.trustHeading }}</h2>
        <div class="mt-6 grid gap-4 md:grid-cols-3">
          <div v-for="item in pricingCopy.trust" :key="item.title" class="rounded-lg border bg-card p-5">
            <h3 class="text-lg">{{ item.title }}</h3>
            <p class="mt-2 text-sm text-muted-foreground font-sans">{{ item.body }}</p>
          </div>
        </div>
      </section>

      <section class="max-w-3xl mx-auto px-4 pb-16" :aria-labelledby="'faq-title'">
        <h2 id="faq-title" class="text-3xl leading-tight">{{ pricingCopy.faqHeading }}</h2>
        <div class="mt-6 divide-y divide-border rounded-lg border bg-card px-4 sm:px-6">
          <details v-for="item in pricingCopy.faq" :key="item.q" class="group py-4">
            <summary class="cursor-pointer text-base font-bold font-sans">{{ item.q }}</summary>
            <p class="mt-2 text-sm leading-relaxed text-muted-foreground font-sans">{{ item.a }}</p>
          </details>
        </div>
      </section>
    </main>
    <SiteFooter />
  </div>
</template>
