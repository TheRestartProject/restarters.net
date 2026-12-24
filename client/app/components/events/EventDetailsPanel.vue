<script setup>
import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useEventComputed } from '~/composables/useEventComputed.js'
import { useCalendarLinks } from '~/composables/useCalendarLinks.js'
import { useSessionStore } from '~/stores/session.js'
import { useSsoBridge } from '~/composables/useSsoBridge.js'
import EventVenueMap from './EventVenueMap.vue'
import EventCollapsibleSection from './EventCollapsibleSection.vue'

// Gap 9: develop's EventDetails.vue renders a bordered, icon-led row list
// (date [+ add-to-calendar dropdown], time, talk-thread, hosts, link,
// location [+ map]). This is that same icon+border-row list, in its own
// component, placed in the page's left column (gap 4's 2-col layout) below the
// header, matching EventPage.vue's structure (EventHeading, then
// EventDetails+EventDescription side-by-side with EventAttendance).
const props = defineProps({
  event: {
    type: Object,
    required: true,
  },
  // Confirmed attendees with role === EVENT_ROLE_HOST (gap 10) - raw
  // attendee objects from useEventAttendance(id).hosts, itself a filter
  // over the attendee list the page already fetches (GET /api/v2/events/
  // {id}/attendees). Real data, not a new endpoint.
  hosts: {
    type: Array,
    default: () => [],
  },
})

const { t } = useI18n()
const { upcoming, finished, date, start, end, timezone } = useEventComputed(() => props.event)

// Phones only, unlike live: a finished event's map starts folded behind
// "View map". Tapping it shows the map in place and the usual outside-map link
// takes its place. Wider screens always show both, as live does.
const mapFolded = ref(true)
const mapFoldedOnPhone = computed(() => finished.value && mapFolded.value)
const outsideMap = ref(null)

// The button goes as the map opens; the link in its place takes the focus.
async function showMap() {
  mapFolded.value = false
  await nextTick()
  outsideMap.value?.focus()
}

const calendarLinks = useCalendarLinks(() => props.event)

// Gap 11: EventDetails.vue's "Talk thread" row (talk_ico.svg link) -
// app/Http/Resources/Party.php's `discourse_thread` is only present (non-
// null) when the caller is a confirmed attendee, mirroring view.blade.php's
// `$discourseThread` gate server-side - so, per that field's own doc
// comment, no extra client-side isAttending check is needed here (unlike
// Group.discourse_group, which is unconditionally public and has no such
// gate). Same {discourse_url}/t/{id} URL-building pattern as
// pages/group/view/[id].vue's discourseGroup.
const sessionStore = useSessionStore()
const { followTalkLink } = useSsoBridge()
const discourseThread = computed(() => {
  const id = props.event.discourse_thread
  const base = sessionStore.config?.discourse_url
  return id && base ? `${base}/t/${id}` : null
})
</script>

<template>
  <!-- EventDetails.vue:1 - plain <CollapsibleSection> with neither `collapsed`
       nor `hide-title` set, i.e. both default to false: the title shows on
       mobile AND desktop, and the section starts expanded on mobile (still
       with the +/- toggle) rather than collapsed. Our EventCollapsibleSection
       defaults `collapsed` to true (EventDescription.vue's `collapsed
       hide-title` case), so that has to be overridden explicitly here. -->
  <EventCollapsibleSection :collapsed="false" data-testid="event-details-panel">
    <template #title>
      <h2 class="mb-0">{{ t('events.event_details') }}</h2>
    </template>

    <div class="detail-row detail-row--thick d-flex justify-content-between flex-wrap pt-1 pb-1">
      <div class="d-flex">
        <img src="/icons/date_ico.svg" alt="" class="detail-icon me-2">
        <div data-testid="event-details-date">{{ date }}</div>
      </div>
      <!-- BDropdown rather than a raw Bootstrap `data-bs-toggle` dropdown:
           Bootstrap's own JS isn't loaded in the Nuxt client, so the raw
           version never opened. -->
      <BDropdown
        v-if="upcoming && calendarLinks"
        :text="t('calendars.add_to_calendar')"
        variant="white"
        no-caret
        class="linkdrop"
        data-testid="event-view-calendar-dropdown"
      >
        <BDropdownItem :href="calendarLinks.google" target="_blank" rel="noopener" data-testid="event-view-calendar-google">{{ t('events.calendar_google') }}</BDropdownItem>
        <BDropdownItem :href="calendarLinks.webOutlook" target="_blank" rel="noopener" data-testid="event-view-calendar-outlook">{{ t('events.calendar_outlook') }}</BDropdownItem>
        <BDropdownItem :href="calendarLinks.ics" target="_blank" rel="noopener" data-testid="event-view-calendar-ics">{{ t('events.calendar_ical') }}</BDropdownItem>
        <BDropdownItem :href="calendarLinks.yahoo" target="_blank" rel="noopener" data-testid="event-view-calendar-yahoo">{{ t('events.calendar_yahoo') }}</BDropdownItem>
      </BDropdown>
    </div>

    <div class="detail-row d-flex pt-1 pb-1">
      <img src="/icons/time_ico.svg" alt="" class="detail-icon me-2">
      <div data-testid="event-details-time">
        {{ start }}-{{ end }} <span class="text-muted small">{{ timezone }}</span>
      </div>
    </div>

    <div v-if="discourseThread" class="detail-row d-flex pt-1 pb-1" data-testid="event-details-talk">
      <img src="/icons/talk_ico.svg" alt="" class="detail-icon me-2">
      <a :href="discourseThread" @click="followTalkLink($event, discourseThread)">{{ t('events.talk_thread') }}</a>
    </div>

    <div v-if="hosts.length" class="detail-row d-flex pt-1 pb-1" data-testid="event-details-hosts">
      <img src="/icons/host_ico.svg" alt="" class="detail-icon me-2">
      <div>
        <div v-for="host in hosts" :key="host.id">{{ host.volunteer ? host.volunteer.name : host.fullName }}</div>
      </div>
    </div>

    <div v-if="event.link" class="detail-row d-flex pt-1 pb-1" data-testid="event-view-link">
      <img src="/icons/link_ico.svg" alt="" class="detail-icon me-2">
      <a :href="event.link" target="_blank" rel="noopener" class="text-truncate" data-testid="event-view-link-anchor">{{ event.link }}</a>
    </div>

    <div v-if="!event.online && event.location" class="detail-row d-flex justify-content-between flex-wrap pt-1 pb-1" data-testid="event-view-venue">
      <div class="d-flex">
        <img src="/icons/map_marker_ico.svg" alt="" class="detail-icon me-2">
        <div>{{ event.location }}</div>
      </div>
      <button
        v-if="event.lat && event.lng && mapFoldedOnPhone"
        type="button"
        class="btn btn-link p-0 text-nowrap map-toggle d-md-none"
        aria-expanded="false"
        aria-controls="event-venue-map-wrap"
        data-testid="event-view-map-toggle"
        @click="showMap"
      >
        {{ t('events.view_map') }}
      </button>
      <a
        v-if="event.lat && event.lng"
        ref="outsideMap"
        :class="{ 'd-none d-md-inline': mapFoldedOnPhone }"
        :href="`https://www.openstreetmap.org/?mlat=${event.lat}&mlon=${event.lng}#map=20/${event.lat}/${event.lng}`"
        target="_blank"
        rel="noopener"
        class="text-nowrap"
      >
        {{ t('events.view_map') }}
      </a>
    </div>

    <!-- Keyed on the fold so the map is built again once it is visible:
         Leaflet sizes itself wrongly inside a hidden element. -->
    <div
      v-if="!event.online && event.lat && event.lng"
      id="event-venue-map-wrap"
      :class="{ 'd-none d-md-block': mapFoldedOnPhone }"
    >
      <EventVenueMap
        :key="mapFoldedOnPhone ? 'folded' : 'open'"
        :lat="event.lat"
        :lng="event.lng"
        class="mt-2"
      />
    </div>
  </EventCollapsibleSection>
</template>

<style scoped>
.detail-row {
  border-top: 1px solid #222;
}

.detail-row--thick {
  border-top-width: 2px;
}

.detail-icon {
  width: 24px;
  height: 24px;
}

.map-toggle {
  min-height: 44px;
  margin: -10px 0;
}
</style>
