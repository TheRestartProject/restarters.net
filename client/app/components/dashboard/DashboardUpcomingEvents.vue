<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

// Nested inside DashboardYourGroups.vue's single "Your Groups" panel (legacy
// dyg-layout's right-hand column) as an <h3> sub-section - not a standalone
// panel/<h2> of its own.
const props = defineProps({
  events: {
    type: Array,
    default: () => [],
  },
  // Gates the "Add" (event) button - true when the user is Host on at least
  // one of their dashboard groups (see DashboardYourGroups' amAHost).
  amAHost: {
    type: Boolean,
    default: false,
  },
})

const { t, locale } = useI18n()

const sortedEvents = computed(() =>
  [...props.events].sort((a, b) => new Date(a.start) - new Date(b.start))
)

function dayOfMonth(iso) {
  return new Date(iso).getDate()
}

function month(iso) {
  return new Date(iso).toLocaleDateString(locale.value, { month: 'short' })
}

function dateLabel(iso) {
  return new Date(iso).toLocaleDateString(locale.value, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

// Phones depart from live: no weekday, and the year only when it is not this
// year, so the line fits beside the date box.
function shortDateLabel(iso) {
  const date = new Date(iso)
  const options = { day: 'numeric', month: 'short' }

  if (date.getFullYear() !== new Date().getFullYear()) {
    options.year = 'numeric'
  }

  return date.toLocaleDateString(locale.value, options)
}

// How many events a phone lists; "See all events" below reaches the rest.
const PHONE_EVENT_LIMIT = 4

function timeLabel(iso) {
  return new Date(iso).toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit' })
}
</script>

<template>
  <div data-testid="dashboard-upcoming-events">
    <div class="d-flex justify-content-between">
      <div>
        <h3>{{ t('dashboard.upcoming_events_title') }}</h3>
        <p v-if="sortedEvents.length" class="d-none d-md-block">{{ t('dashboard.upcoming_events_subtitle') }}</p>
        <p v-else data-testid="upcoming-events-empty">{{ t('events.no_upcoming_for_your_groups') }}.</p>
      </div>
      <div>
        <BButton
          v-if="amAHost"
          variant="primary"
          to="/party/create"
          class="text-nowrap"
          data-testid="upcoming-events-add"
        >
          {{ t('dashboard.add_event') }}
        </BButton>
      </div>
    </div>

    <ul v-if="sortedEvents.length" class="list-unstyled" data-testid="upcoming-events-list">
      <!-- develop's DashboardEvent.vue: the WHOLE row is a single
           `<div @click="goto" class="clickme">` navigating to
           /party/view/{id} - not just the title. Reproduced here as one
           NuxtLink wrapping the date box, title, timestamp and avatar. -->
      <li
        v-for="(event, index) in sortedEvents"
        :key="event.id"
        class="border-bottom"
        :class="{ 'beyond-phone-limit': index >= PHONE_EVENT_LIMIT }"
        :data-testid="`upcoming-event-${event.id}`"
      >
        <NuxtLink
          :to="`/party/view/${event.id}`"
          class="event-row d-flex align-items-center py-2"
          :data-testid="`upcoming-event-link-${event.id}`"
        >
          <div class="datebox text-center fw-bold me-2">
            <div class="day">{{ dayOfMonth(event.start) }}</div>
            <div class="month">{{ month(event.start) }}</div>
          </div>

          <div class="flex-grow-1">
            <span>{{ event.title }}</span>
            <BBadge
              v-if="event.online"
              variant="primary"
              pill
              class="ms-1 nounderline"
              :data-testid="`upcoming-event-online-${event.id}`"
            >
              {{ t('events.online') }}
            </BBadge>
            <div class="small">
              <span class="d-none d-md-inline">{{ dateLabel(event.start) }}</span>
              <span class="d-md-none" :data-testid="`upcoming-event-short-date-${event.id}`">{{ shortDateLabel(event.start) }}</span>
              {{ timeLabel(event.start) }}
              <span v-if="event.end" class="d-none d-md-inline">- {{ timeLabel(event.end) }}</span>
            </div>
          </div>

          <img
            :src="event.group.image_url || '/images/placeholder-avatar.webp'"
            alt=""
            width="48"
            height="48"
            class="group-avatar ms-2"
          >
        </NuxtLink>
      </li>
    </ul>

    <div class="d-flex justify-content-end">
      <NuxtLink to="/party" data-testid="upcoming-events-see-all">
        {{ t('partials.see_all_events') }}
      </NuxtLink>
    </div>
  </div>
</template>

<style scoped lang="scss">
@media (max-width: 767.98px) {
  .beyond-phone-limit {
    display: none;
  }
}

h3 {
  font-size: 1rem;
  font-weight: bold;
}

.datebox {
  width: 48px;

  .day {
    font-size: 1.5rem;
    line-height: 1.5rem;
  }
}

.group-avatar {
  border: 1px solid #222;
}

.nounderline {
  text-decoration: none !important;
}

/* Bootstrap's .border-bottom utility is $enable-important-utilities (its
   default #dee2e6 grey wins over a plain override) - develop's
   DashboardEvent.vue divides rows with a solid `<hr />` styled
   `border-top: 1px solid black`. */
.border-bottom {
  border-bottom-color: #000 !important;
}

/* The whole row is now the click target (see the template comment) -
   develop's version is a plain, unstyled div (no link colours/underline at
   all), so neutralise the anchor's default styling to match. */
.event-row {
  color: inherit;
  text-decoration: none;

  &:hover,
  &:focus {
    color: inherit;
    text-decoration: none;
  }
}
</style>
