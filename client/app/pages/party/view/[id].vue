<script setup>
import LoadingPlaceholder from '~/components/LoadingPlaceholder.vue'
import { computed, onMounted, ref, watch } from 'vue'
import clip from 'text-clipper'
import { useToastStore } from '~/stores/toast.js'
import { useI18n } from 'vue-i18n'
import { useEventsStore } from '~/stores/events.js'
import { useGroupsStore } from '~/stores/groups.js'
import { useDevicesStore } from '~/stores/devices.js'
import { useAuth } from '~/composables/useAuth.js'
import { useEventComputed } from '~/composables/useEventComputed.js'
import { useEventAttendance } from '~/composables/useEventAttendance.js'
import { useCo2Equivalent } from '~/composables/useCo2Equivalent.js'
import { useUploadedImageUrl } from '~/composables/useUploadedImageUrl.js'
import EventAttendees from '~/components/events/EventAttendees.vue'
import EventInviteModal from '~/components/events/EventInviteModal.vue'
import EventAddVolunteerModal from '~/components/events/EventAddVolunteerModal.vue'
import EventCollapsibleSection from '~/components/events/EventCollapsibleSection.vue'
import EventDetailsPanel from '~/components/events/EventDetailsPanel.vue'
import EventActionsDropdown from '~/components/events/EventActionsDropdown.vue'
import EventShareStatsModal from '~/components/events/EventShareStatsModal.vue'
import StatsShareImageModal from '~/components/events/StatsShareImageModal.vue'
import EventImagesGallery from '~/components/events/EventImagesGallery.vue'
import EventDevicesPanel from '~/components/devices/EventDevicesPanel.vue'

// /party/view/[id] - resources/views/events/view.blade.php +
// resources/js/components/EventPage.vue (+ EventHeading/EventActions/
// EventDetails/EventDescription/EventAttendance/EventAttendee/EventStats/
// EventDevices) are the functional spec (design.md §6.2 section 4;
// api-contracts-phase-c.md C1a-g). Public page (no `auth: true` -
// routes/web.php:92 has no auth middleware on GET /party/view/{id}), same
// as the legacy route which allows anonymous viewing with
// show_login_join_to_anons.
//
// Device add/edit/delete (C5) is wired in via
// components/devices/EventDevicesPanel.vue, gated on the same `canedit`
// approximation as the Edit/Duplicate/Delete event actions below - it
// renders read-only rows for everyone else. The create/edit/duplicate
// *event* forms + moderation-approve `.event-approve` select (C4) remain
// separate pages/slices; this page only shows the muted "requires
// moderation" note EventDescription.vue already shows today, no approve
// control.
//
// RES gap-closure pass (parity-v2/events.md, gaps 2/3/4/8/9/10/12/15/21):
// header consolidated into a single EventActionsDropdown (gap 2) with the
// 5px/1px border treatment + vertical divider (gap 8); date/time/hosts/
// link/location pulled into EventDetailsPanel with icons + bordered rows
// (gap 9) including named hosts (gap 10, sourced from the attendee list -
// no new endpoint); page laid out in EventPage.vue's 2-col grid at md+
// (gap 4); description truncated with a Read more/less toggle (gap 12);
// items-fixed/environmental-impact side by side with a CO2 equivalence
// description + info popover + share button (gap 15); a "Share event
// stats" modal (gap 3, embed-code half only - see EventShareStatsModal.vue's
// doc comment for what's deliberately not reproduced).
//
// Gaps 5/11/13/14:
// - gap 11, Discourse "Talk thread": EventDetailsPanel.vue, from
//   session config discourse_url + the resource's discourse_thread.
// - gap 5, event photos: EventImagesGallery.vue, read-only. develop's
//   EventImages/EventImage/EventImageModal carry no delete affordance at
//   all (the "Remove file" dropzone belongs to the separate edit page), so
//   a delete button here would be invention rather than parity.
// - gap 13, inline headcounts: EventAttendanceCount.vue via
//   updateHeadcount() below.
// - gap 14, add volunteer: EventAddVolunteerModal.vue. PUT
//   /api/events/{id}/volunteers sits under the same auth:sanctum,api group
//   as every v2 route this client already calls, so the existing bearer
//   token just works - it being outside the /api/v2 prefix was never the
//   obstacle it was recorded as.

const { t } = useI18n()
const route = useRoute()
const eventsStore = useEventsStore()
const groupsStore = useGroupsStore()
const devicesStore = useDevicesStore()
const { hasRole, loggedIn } = useAuth()

const id = computed(() => Number(route.params.id))

const event = computed(() => eventsStore.current.data)
const { upcoming, finished, inProgress, dayOfMonth, month } = useEventComputed(event)
const { hosts } = useEventAttendance(id)
const { equivalentConsumer, popoverConsumer } = useCo2Equivalent()
const { uploadedImageUrl } = useUploadedImageUrl()

const isAttending = computed(() => !!event.value?.attending)
// An invitation the viewer hasn't accepted yet (view.blade.php's pending
// banner); accepting is the same RSVP call, which resolves the invite.
const invitationPending = computed(() => !!event.value?.invitation_pending && !isAttending.value)
const approved = computed(() => !!event.value?.approved)

// --- Permissions --------------------------------------------------------
// The v2 Event resource carries no canedit/candelete/permissions field
// (unlike Group's - see docs/nuxt-migration/api-gaps.md Phase C), so these
// are a best-effort client approximation of
// Fixometer::userHasEditPartyPermission()/userHasDeletePartyPermission():
// Administrator always qualifies (exact parity); NetworkCoordinator's
// per-network match can't be checked client-side (no network-membership
// data is exposed anywhere in the API today) so is deliberately NOT
// granted for edit/delete here - a safe false-negative (button hidden for
// some legitimate NCs), never a false-positive, and the server remains the
// real enforcement point regardless. Host is approximated from
// GET /api/v2/dashboard's your_groups[].role, the same capped-at-5,
// best-effort source pages/party/index.vue already uses for its "hosting"
// badge.
const isAdmin = computed(() => hasRole('Administrator'))
// Memberships come from GET /api/v2/users/me/groups (uncapped, role per
// group) rather than the dashboard's your_groups (capped at 5 and only
// fresh after visiting /dashboard) - the stale-cap variant hid the device
// panel from hosts of newly created groups.
const hostedGroupIds = computed(() =>
  (groupsStore.memberships || []).filter((g) => g.role === 3).map((g) => g.id)
)
const memberGroupIds = computed(() => (groupsStore.memberships || []).map((g) => g.id))
const isHostOfGroup = computed(() => !!event.value?.group && hostedGroupIds.value.includes(event.value.group.id))
const inGroup = computed(() => !!event.value?.group && memberGroupIds.value.includes(event.value.group.id))

const canedit = computed(() => isAdmin.value || isHostOfGroup.value)
// Party::canDelete() (zero devices) is a client-side-only confirm-dialog
// rule today, not enforced by the DELETE endpoint either
// (api-contracts-phase-c.md C1g judgment call 4) - replicated here to
// match, not added server-side.
const candelete = computed(() => canedit.value && devicesStore.list(id.value).length === 0)

const groupImage = computed(() => uploadedImageUrl(event.value?.group?.image) || '/images/placeholder-avatar.webp')

// Environmental impact block (gap D1) - models GroupStats.vue's
// group-stats-impact stat cards for the same look (white box, teal count,
// see this page's <style>), rounded to whole kg the way that component
// rounds waste/co2 for the group page (StatsImpact.vue's fixometer/tonnes
// rounding doesn't apply here). Fields come straight off Party::
// getEventStats() (app/Party.php) via the resource's `stats` object -
// confirmed against a live GET /api/v2/events/{id}: waste_total, co2_total,
// dead_devices, repairable_devices, no_weight_powered, no_weight_unpowered.
function kg(value) {
  return `${Math.round(value ?? 0).toLocaleString()} kg`
}

// Gap 12: develop truncates the description to 440 characters behind a
// Read more/Read less toggle (EventDescription.vue's ReadMore, max-chars
// 440), using text-clipper for mid-tag-safe HTML clipping (a plain
// substring cut can sever a tag half-open) - a CSS max-height clamp
// approximated this before, but the cutoff point visibly differed from
// develop's. `needsTruncating` is simplified from ReadMore's own version:
// that component compares html-to-text renderings of the original vs
// clipped HTML (to tolerate text-clipper's own serialization not being
// byte-identical even when nothing was cut) - a direct string comparison
// is enough here, since text-clipper returns the *original* string
// unchanged whenever clipping wasn't needed.
const descriptionExpanded = ref(false)
const clippedDescription = computed(() => {
  const html = event.value?.description
  return html ? clip(html, 440, { html: true }) : ''
})
const descriptionNeedsTruncating = computed(() => {
  const html = event.value?.description
  return !!html && clippedDescription.value !== html
})

const showInvite = ref(false)
const showAddVolunteer = ref(false)
const showShareStats = ref(false)
// StatsImpact.vue's CO2-card "Share this" trigger opens a DIFFERENT modal
// from the header dropdown's "Share event stats" (showShareStats above,
// EventShareStatsModal's embed-code iframe) - this one is the canvas-
// painted social-image generator (StatsShareImageModal.vue), matching
// group/view/[id].vue's identical showShareImage/shareImageCount pair for
// its own CO2 card.
const showShareImage = ref(false)
const shareImageCount = computed(() => Math.round(event.value?.stats?.co2_total ?? 0))
const confirmingDelete = ref(false)
const deleting = ref(false)
const attendPending = ref(false)
const requestingReview = ref(false)
const showFollowPrompt = ref(false)
const nowFollowing = ref(false)
const co2InfoButton = ref(null)
const co2EquivalentInfoButton = ref(null)
const devicesPanel = ref(null)

// Phones only: during an event the items list sits far down the page, so
// people who record items get a button under the header that opens it and
// takes them there. The section itself stays where live has it.
const showJumpToItems = computed(() => inProgress.value && canedit.value)
function jumpToItems() {
  devicesPanel.value?.reveal()
}

useHead({ title: computed(() => event.value?.title || t('events.events')) })

function load() {
  eventsStore.fetchEvent(id.value)
  eventsStore.fetchAttendees(id.value)
  // The device list lives in stores/devices.js (C5), not
  // stores/events.js#devices/fetchDevices (C3) - see stores/devices.js's
  // doc comment for why that field was left in place rather than removed.
  devicesStore.fetchForEvent(id.value)
  if (loggedIn.value) {
    groupsStore.fetchMemberships().catch(() => {})
  }
}

function retry() {
  load()
}

// Following an emailed invite again finds its code spent, and the server can't tell that it's someone
// already going (the client signs in with a token, not the session the link arrives in). So wait for the
// event to load, and only warn someone who isn't.
function warnOfInvalidInviteUnlessGoing() {
  let done = false
  let stop = null
  stop = watch(
    () => (event.value?.id === id.value ? event.value : null),
    (loaded) => {
      if (done || !loaded) return
      done = true
      if (!loaded.attending) {
        useToastStore().error(t('events.invite_invalid'))
      }
      stop?.()
    },
    { immediate: true },
  )
  if (done) stop()
}

onMounted(() => {
  load()

  // Email accept-invite redirector query flags (see group/view/[id].vue).
  // The legacy party flow only flashed the invalid case; the joined toast
  // is a small consistency addition (client.events.invite_confirmed).
  if (route.query.joined === '1') {
    useToastStore().success(t('client.events.invite_confirmed'))
  } else if (route.query.invite === 'invalid') {
    warnOfInvalidInviteUnlessGoing()
  }
  if (route.query.joined || route.query.invite) {
    const { joined, invite, ...rest } = route.query
    navigateTo({ query: rest }, { replace: true })
  }
})

async function onRsvp() {
  attendPending.value = true

  try {
    const result = await eventsStore.attend(id.value)
    if (result?.prompt_follow_group) {
      showFollowPrompt.value = true
    }
  } catch {
    // Store already reverted the optimistic state and pushed a toast.
  } finally {
    attendPending.value = false
  }
}

async function onCancelRsvp() {
  attendPending.value = true

  try {
    await eventsStore.unattend(id.value)
  } catch {
    // Store already reverted the optimistic state and pushed a toast.
  } finally {
    attendPending.value = false
  }
}

// "Request review" — emails confirmed attendees asking them to review the
// event's repairs (the old event-request-review modal / getContributions).
// Choosing it only opens a confirmation modal, as on live: sending is a bulk
// email to every attendee, so it must not fire on a single misclick.
const confirmingReview = ref(false)

async function onRequestReview() {
  confirmingReview.value = false
  requestingReview.value = true
  try {
    await eventsStore.requestReview(id.value)
    useToastStore().success(t('events.review_requested'))
  } catch {
    useToastStore().error(t('events.review_requested_permissions'))
  } finally {
    requestingReview.value = false
  }
}

// Join the hosting group from the event page (the old /group/join/{id} link,
// which is a dead web route now — join is POST /api/v2/groups/{id}/members/me).
async function joinHostingGroup() {
  if (!event.value?.group) return
  await followGroup()
}

// Replaces the Blade session flash pair 'prompt-follow-group' ->
// 'now-following-group' (view.blade.php:42-58): shown after a successful
// RSVP when the caller isn't already in the hosting group
// (api-contracts-phase-c.md C1c's `prompt_follow_group` flag).
async function followGroup() {
  if (!event.value?.group) return
  await groupsStore.join(event.value.group.id).catch(() => {})
  showFollowPrompt.value = false
  nowFollowing.value = true
}

function askDelete() {
  confirmingDelete.value = true
}

function cancelDelete() {
  confirmingDelete.value = false
}

async function confirmDelete() {
  confirmingDelete.value = false
  deleting.value = true

  try {
    await eventsStore.deleteEvent(id.value)
    await navigateTo('/party')
  } catch {
    // Store already toasted the error.
  } finally {
    deleting.value = false
  }
}

// Gap 13: EventAttendanceCount.vue's +/- stepper (EventAttendees.vue,
// wired below). PATCH /api/v2/events/{id} validates the full set of
// required event fields on every call (EventController::validateEventParams,
// same as a normal edit), not just participants/volunteers in isolation -
// so this resends the event's own current field values alongside the
// changed count, mirroring EventForm.vue's own update payload shape.
async function updateHeadcount(field, value) {
  if (!event.value) return

  const payload = {
    start: event.value.start,
    end: event.value.end,
    title: event.value.title,
    description: event.value.description,
    location: event.value.location || null,
    online: event.value.online,
    link: event.value.link || null,
    timezone: event.value.timezone || null,
    network_data: JSON.stringify(event.value.network_data || {}),
    [field]: value,
  }

  try {
    await eventsStore.updateEventCount(id.value, payload, field, value)
  } catch {
    useToastStore().error(t('events.edit_failed'))
  }
}

// Gap 14: EventAttendance.vue's own EventAddVolunteerModal always refetches
// on close (`@hide="fetchVolunteers"`), not just on a confirmed success -
// matched here rather than only refetching from the modal's own success
// path, since the modal has no way to signal "nothing changed" vs
// "cancelled" that would make skipping the refetch worthwhile.
function closeAddVolunteer() {
  showAddVolunteer.value = false
  eventsStore.fetchAttendees(id.value)
}
</script>

<template>
  <div class="container py-4" data-testid="event-view-page">
    <div v-if="eventsStore.current.loading" data-testid="event-view-loading">
      <LoadingPlaceholder height="6rem" />
    </div>

    <BAlert
      v-else-if="eventsStore.current.error"
      :model-value="true"
      variant="danger"
      data-testid="event-view-error"
    >
      <p>{{ t('client.events.view_load_error') }}</p>
      <BButton variant="danger" data-testid="event-view-retry" @click="retry">
        {{ t('client.dashboard.retry') }}
      </BButton>
    </BAlert>

    <template v-else-if="event">
      <!-- RSVP status banners (view.blade.php:17-58) -->
      <BAlert v-if="isAttending && !finished" :model-value="true" variant="success" class="rsvp-banner" data-testid="event-view-rsvp-banner">
        <div class="rsvp-banner__row d-flex justify-content-between align-items-center flex-wrap">
          <span>{{ t('events.rsvp_message') }}</span>
          <BButton variant="secondary" :disabled="attendPending" data-testid="event-view-unattend" @click="onCancelRsvp">
            {{ t('events.rsvp_button') }}
          </BButton>
        </div>
      </BAlert>

      <BAlert v-if="invitationPending && !finished" :model-value="true" variant="info" data-testid="event-view-pending-invite-banner">
        <div class="d-flex justify-content-between align-items-center flex-wrap">
          <span>{{ t('events.pending_rsvp_message') }}</span>
          <BButton variant="primary" :disabled="attendPending" data-testid="event-view-accept-invite" @click="onRsvp">
            {{ t('events.pending_rsvp_button') }}
          </BButton>
        </div>
      </BAlert>

      <BAlert v-if="showFollowPrompt" :model-value="true" variant="info" data-testid="event-view-follow-prompt">
        <div class="d-flex justify-content-between align-items-center flex-wrap">
          <span>{{ t('events.follow_hosting_group', { group: event.group ? event.group.name : '' }) }}</span>
          <BButton variant="info" data-testid="event-view-follow-group-prompt" @click="followGroup">
            {{ t('groups.join_group_button') }}
          </BButton>
        </div>
      </BAlert>

      <BAlert v-if="nowFollowing" :model-value="true" variant="success" data-testid="event-view-now-following">
        {{ t('client.events.now_following_group') }}
      </BAlert>

      <!-- Header (gap 8: 5px top border, 1px bottom border, vertical divider
           between the date/title block and the group/actions block). -->
      <header class="event-header mb-4" data-testid="event-view-header">
        <div class="eh-layout">
          <div class="d-flex eh-left">
            <div class="datebox text-center fw-bold me-3" data-testid="event-view-date">
              <div class="day">{{ dayOfMonth }}</div>
              <div class="month">{{ month }}</div>
            </div>
            <div>
              <h1 data-testid="event-view-title">
                {{ event.title }}
                <BBadge v-if="event.online" variant="primary" pill data-testid="event-view-online">{{ t('events.online') }}</BBadge>
              </h1>
            </div>
          </div>

          <div class="eh-right d-flex justify-content-between align-items-start flex-wrap gap-2">
            <div v-if="event.group" class="eh-group d-flex align-items-center mb-1">
              <img :src="groupImage" alt="" width="50" height="50" class="me-2 group-avatar">
              <span>
                {{ t('events.organised_by', { group: '' }) }}
                <NuxtLink :to="`/group/view/${event.group.id}`" class="fw-bold" data-testid="event-view-group">
                  {{ event.group.name }}
                </NuxtLink>
              </span>
            </div>

            <div class="d-flex align-items-start gap-2 flex-wrap">
              <!-- Anonymous-only "log in to RSVP" link. develop has no
                   standalone RSVP entry point for logged-in users - that lives
                   in EventActionsDropdown - and the dropdown doesn't render at
                   all when !loggedIn. -->
              <NuxtLink
                v-if="!isAttending && !finished && !loggedIn"
                to="/login"
                class="btn btn-primary"
                data-testid="event-view-login-to-rsvp"
              >
                {{ t('events.RSVP') }}
              </NuxtLink>

              <!-- Gap 2: every other event action lives in one dropdown. -->
              <EventActionsDropdown
                v-if="loggedIn"
                :event-id="id"
                :canedit="canedit"
                :candelete="candelete"
                :is-admin="isAdmin"
                :is-attending="isAttending"
                :upcoming="upcoming"
                :approved="approved"
                :finished="finished"
                :in-group="inGroup"
                :has-group="!!event.group"
                @rsvp="onRsvp"
                @invite="showInvite = true"
                @request-review="confirmingReview = true"
                @share-stats="showShareStats = true"
                @follow-group="joinHostingGroup"
                @delete="askDelete"
              />
            </div>
          </div>
        </div>
      </header>

      <button
        v-if="showJumpToItems"
        type="button"
        class="jump-to-items d-md-none mb-4"
        data-testid="event-view-jump-to-items"
        @click="jumpToItems"
      >
        <img :src="'/images/tv.svg'" alt="" class="me-2">
        {{ t('devices.title_items_at_event') }}
        <span class="fw-normal ms-1">({{ devicesStore.list(id).length }})</span>
        <img :src="'/images/dropdown-arrow.svg'" alt="" class="jump-to-items__arrow ms-auto">
      </button>

      <!-- Gap 4: 2-column grid at md+ (details+description left, attendance
           right), matching EventPage.vue's .ep-layout. -->
      <div class="ep-layout mb-4">
        <div>
          <EventDetailsPanel :event="event" :hosts="hosts" />

          <section class="mt-4" data-testid="event-view-description">
            <!-- EventDescription.vue:2 - CollapsibleSection, `collapsed`
                 and `hide-title`. This was a bare heading, which meant the
                 mobile collapse toggle was missing: a long description could
                 not be collapsed on a phone, which is the whole point of the
                 component develop uses here. -->
            <EventCollapsibleSection collapsed hide-title>
              <template #title>
                <h2 class="mb-0">{{ t('events.event_description') }}</h2>
              </template>
            <div
              v-if="event.description"
              class="description-content"
              data-testid="event-view-description-content"
            >
              <!-- eslint-disable-next-line vue/no-v-html -->
              <div v-html="descriptionNeedsTruncating && !descriptionExpanded ? clippedDescription : event.description" />
            </div>
            <button
              v-if="descriptionNeedsTruncating"
              type="button"
              class="btn btn-link px-0"
              data-testid="event-view-description-toggle"
              @click="descriptionExpanded = !descriptionExpanded"
            >
              <!-- eslint-disable-next-line vue/no-v-html -->
              <span v-html="descriptionExpanded ? t('events.read_less') : t('events.read_more')" />
            </button>
              <p v-if="!approved" class="small text-muted" data-testid="event-view-moderation-note">
                {{ t('partials.event_requires_moderation_by_an_admin') }}.
              </p>
            </EventCollapsibleSection>
          </section>
        </div>

        <div>
          <!-- Attendance -->
          <EventAttendees
            :event-id="id"
            :confirmed="eventsStore.attendees.data.confirmed"
            :invited="eventsStore.attendees.data.invited"
            :loading="eventsStore.attendees.loading"
            :canedit="canedit"
            :upcoming="upcoming"
            :approved="approved"
            :finished="finished"
            :participants="event.stats ? (event.stats.participants ?? 0) : null"
            :volunteers="event.stats ? (event.stats.volunteers ?? 0) : null"
            @invite="showInvite = true"
            @add-volunteer="showAddVolunteer = true"
            @update-participants="updateHeadcount('participants', $event)"
            @update-volunteers="updateHeadcount('volunteers', $event)"
          />
        </div>
      </div>

      <!-- Gap 5: event-photos gallery, unblocked now the resource returns
           `images` - EventPage.vue only renders EventImages.vue when
           images.length, same as the component's own v-if. -->
      <EventImagesGallery :images="event.images || []" class="mb-4" />

      <!-- Stats (event.stats, already on the resource - api-contracts-phase-c.md C1a).
           Gap 15: items-fixed and environmental-impact side by side in a
           2-column grid with a divider, both using the same icon-card
           treatment. -->
      <div v-if="finished && event.stats" class="stats-grid mb-4">
        <section class="statsborder" data-testid="event-view-stats">
          <h2 class="mt-2 mb-2">{{ t('events.items_fixed') }}</h2>
          <div class="stat-cards stat-cards--fixed">
            <!-- EventStatsItems.vue:5 - the fixed-devices card is
                 `variant="primary"` with NO `title` prop, i.e. a $brand-light
                 filled card showing the count alone. The other two are plain
                 white and DO carry a title. This one was rendering white with
                 a "Fixed" label, so it was indistinguishable from them. -->
            <div class="stat-card stat-card--primary" data-testid="event-view-stats-fixed">
              <img src="/images/fixed.svg" alt="" class="stat-card__icon">
              <div class="stat-card__count">{{ event.stats.fixed_devices ?? 0 }}</div>
            </div>
            <div class="stat-card" data-testid="event-view-stats-powered">
              <img src="/images/powered.svg" alt="" class="stat-card__icon">
              <div class="stat-card__count">{{ event.stats.fixed_powered ?? 0 }}</div>
              <div class="stat-card__label">{{ t('devices.powered_items') }}</div>
            </div>
            <div class="stat-card" data-testid="event-view-stats-unpowered">
              <img src="/images/unpowered.svg" alt="" class="stat-card__icon">
              <div class="stat-card__count">{{ event.stats.fixed_unpowered ?? 0 }}</div>
              <div class="stat-card__label">{{ t('devices.unpowered_items') }}</div>
            </div>
          </div>
        </section>

        <section class="statsborder" data-testid="event-view-impact">
          <h2 class="mt-2 mb-2">
            {{ t('events.environmental_impact') }}
            <button ref="co2InfoButton" type="button" class="info-toggle" data-testid="event-view-impact-info">
              <img src="/icons/info_ico_green.svg" alt="" width="20" height="20">
            </button>
            <BPopover :target="co2InfoButton" click html data-testid="event-view-impact-popover">
              <!-- eslint-disable-next-line vue/no-v-html -->
              <div v-html="t('events.impact_calculation')" />
            </BPopover>
          </h2>
          <div class="stat-cards stat-cards--impact">
            <div class="stat-card" data-testid="event-view-impact-waste">
              <img src="/images/trash.svg" alt="" class="stat-card__icon">
              <div class="stat-card__count">{{ kg(event.stats.waste_total) }}</div>
              <div class="stat-card__label">{{ t('partials.waste_prevented') }}</div>
            </div>
            <div class="stat-card stat-card--co2" data-testid="event-view-impact-co2">
              <img src="/images/cloud-empty.svg" alt="" class="stat-card__icon">
              <div class="stat-card__count">{{ kg(event.stats.co2_total) }}</div>
              <!-- eslint-disable-next-line vue/no-v-html -->
              <div class="stat-card__label" v-html="t('partials.co2')" />
              <!-- StatsValue.vue:18 gates the equivalence description on
                   `count > 0`, so develop shows nothing here for an event
                   with no CO2 recorded. We rendered it unconditionally,
                   producing "that's like growing 0 tree seedlings for 10
                   years" on every zero-impact event. -->
              <div v-if="event.stats.co2_total > 0" class="stat-card__description" data-testid="event-view-impact-equivalent">
                <!-- eslint-disable-next-line vue/no-v-html -->
                <span v-html="equivalentConsumer(event.stats.co2_total)" />
                <button ref="co2EquivalentInfoButton" type="button" class="info-toggle" data-testid="event-view-impact-equivalent-info">
                  <img src="/icons/info_ico_green.svg" alt="" width="20" height="20">
                </button>
                <BPopover :target="co2EquivalentInfoButton" click data-testid="event-view-impact-equivalent-popover">
                  {{ popoverConsumer(Math.round(event.stats.co2_total)) }}
                </BPopover>
              </div>
              <!-- StatsValue.vue's "Share this" - the CO2-card trigger for
                   the social-image modal, distinct from the header
                   dropdown's "Share event stats" embed-code modal above. -->
              <button
                type="button"
                class="btn btn-link p-0 stat-card__share"
                data-testid="event-view-impact-share"
                @click="showShareImage = true"
              >
                {{ t('partials.share_this') }}
              </button>
            </div>
          </div>
</section>
      </div>

      <!-- Devices (C5: add/edit/delete for canedit viewers, read-only rows for everyone else) -->
      <EventDevicesPanel
        ref="devicesPanel"
        :event-id="id"
        :devices="devicesStore.list(id)"
        :loading="devicesStore.listLoading(id)"
        :stats="event.stats"
        :canedit="canedit"
      />

      <EventInviteModal
        :show="showInvite"
        :event-id="id"
        :group-id="event?.group?.id ?? null"
        :group-name="event?.group?.name || ''"
        :shareable-link="event?.shareable_link || ''"
        @close="showInvite = false"
      />

      <EventAddVolunteerModal
        :show="showAddVolunteer"
        :event-id="id"
        :group-id="event.group ? event.group.id : null"
        @close="closeAddVolunteer"
      />

      <EventShareStatsModal
        :show="showShareStats"
        :event-id="id"
        :event-date="event.start"
        :event-name="event.title"
        :fixed-devices="event.stats ? (event.stats.fixed_devices ?? 0) : 0"
        @close="showShareStats = false"
      />

      <StatsShareImageModal
        :show="showShareImage"
        :count="shareImageCount"
        @close="showShareImage = false"
      />

      <BModal
        :model-value="confirmingReview"
        :title="t('events.request_review_modal_heading')"
        no-footer
        data-testid="event-view-request-review-modal"
        @hide="confirmingReview = false"
      >
        <!-- The message is trusted translation HTML (paragraphs), as on live. -->
        <!-- eslint-disable-next-line vue/no-v-html -->
        <div data-testid="event-view-request-review-message" v-html="t('events.request_review_message')" />
        <div class="d-flex justify-content-end gap-2">
          <BButton variant="outline-secondary" data-testid="event-view-request-review-cancel" @click="confirmingReview = false">
            {{ t('events.cancel_requests') }}
          </BButton>
          <BButton variant="primary" data-testid="event-view-request-review-confirm" :disabled="requestingReview" @click="onRequestReview">
            {{ t('events.send_requests') }}
          </BButton>
        </div>
      </BModal>

      <BModal
        :model-value="confirmingDelete"
        :title="t('events.delete_event')"
        no-footer
        data-testid="event-view-delete-modal"
        @hide="cancelDelete"
      >
        <p>{{ t('events.confirm_delete') }}</p>
        <div class="d-flex justify-content-end gap-2">
          <BButton variant="outline-secondary" @click="cancelDelete">
            {{ t('partials.cancel') }}
          </BButton>
          <BButton variant="danger" :disabled="deleting" data-testid="event-view-delete-confirm" @click="confirmDelete">
            {{ t('partials.yes') }}
          </BButton>
        </div>
      </BModal>
    </template>
  </div>
</template>

<style scoped>
/* Exact 70x70 square (gap D7), matching develop's EventHeading.vue .datebox
   (min/max-width/height all pinned to 70px, not just a min-width floor). */
.datebox {
  color: white;
  background-color: #000;
  width: 70px;
  height: 70px;
  padding-top: 8px;
}

.datebox .day {
  font-size: 1.5rem;
  line-height: 1.5rem;
}

/* develop's EventHeading.vue .groupImage crops non-square uploads instead of
   squashing them (gap D7). */
.group-avatar {
  object-fit: cover;
}

/* Gap 8: 5px top border / 1px bottom border on the whole header, with a
   vertical divider (border-right on the left column) between the date/
   title block and the group/actions block at md+ - matches
   EventHeading.vue's .border-top-very-thick/.border-bottom-thin/.bord. */
.event-header {
  border-top: 5px solid #000;
  border-bottom: 1px solid #000;
  padding: 1rem 0;
}

.eh-layout {
  display: grid;
  grid-template-columns: 1fr;
  row-gap: 0.75rem;
}

@media (min-width: 768px) {
  .eh-layout {
    grid-template-columns: 1fr 1fr;
  }

  .eh-left {
    border-right: 1px solid #000;
    padding-right: 1rem;
  }

  .eh-right {
    padding-left: 1rem;
  }
}

/* Gap 4: 2-column grid at md+ (details+description left, attendance
   right), matching EventPage.vue's .ep-layout. */
.ep-layout {
  display: grid;
  grid-template-columns: 1fr;
  row-gap: 1.5rem;
}

@media (min-width: 768px) {
  .ep-layout {
    grid-template-columns: 1fr 1fr;
    column-gap: 2rem;
  }
}

/* EventStats.vue: items fixed and environmental impact side by side, a 20px
   gutter between, each half with its own 1px rule above it (from md) and no
   vertical divider. The cards in each half stretch to the same height. */
.stats-grid {
  display: grid;
  grid-template-columns: 1fr;
}

.statsborder {
  display: flex;
  flex-direction: column;
  margin-top: 20px;

  @media (min-width: 768px) {
    border-top: 1px solid #000;
  }
}

@media (min-width: 768px) {
  .stats-grid {
    grid-template-columns: 1fr 1fr;
    column-gap: 20px;
  }
}

.stat-cards {
  display: grid;
  flex: 1;
  column-gap: 20px;
}

/* EventStatsItems.vue: the fixed count on its own row below md, with powered
   and unpowered under it; 1fr 2fr 2fr from md. */
.stat-cards--fixed {
  grid-template-columns: 1fr 1fr;

  .stat-card--primary {
    grid-column: 1 / -1;
  }

  @media (min-width: 768px) {
    grid-template-columns: 1fr 2fr 2fr;

    .stat-card--primary {
      grid-column: auto;
    }
  }
}

/* StatsImpact.vue: waste and CO2 stacked below md, 1fr 2fr from md. */
.stat-cards--impact {
  grid-template-columns: 1fr;

  @media (min-width: 768px) {
    grid-template-columns: 1fr 2fr;
  }
}

/* StatsValue.vue's .impact-stat: icon, figure and title in fixed rows. */
.stat-card {
  display: grid;
  grid-template-columns: 1fr;
  grid-template-rows: 55px 54px auto;
  align-content: center;
  align-items: center;
  justify-items: center;
  margin-top: 1rem;
  padding: 5px;
  text-align: center;
  background: #fff;
  border: 1px solid #222;
  box-shadow: 5px 5px 0 0 #222;
}

.stat-card__icon {
  align-self: start;
  height: 46px;
  margin-top: 0.5rem;
}

.stat-card__count {
  font-family: 'Asap', sans-serif;
  font-size: 36px;
  font-weight: bold;
  color: #4aaebc;
}

/* $brand-light ground with white text; only the fixed-devices card uses it.
   Doubled up on the class so it beats `.stat-card`'s white background. */
.stat-card.stat-card--primary {
  background: #4aaebc;
  color: #fff;
}

.stat-card.stat-card--primary .stat-card__count {
  color: #fff;
}

/* Horizontal below md, as StatsValue.vue's primary variant. */
@media (max-width: 767.98px) {
  .stat-card.stat-card--primary {
    display: flex;
    justify-content: center;
    align-items: center;
    height: 80px;

    .stat-card__icon,
    .stat-card__count {
      margin: 0 0.5rem 0 0;
    }
  }
}

/* The CO2 card: the comparison and share link under the figure, split from it
   by a dashed line (.impact-stat-description). */
.stat-card--co2 {
  grid-template-rows: 55px 54px auto auto auto;
  align-content: start;
}

.stat-card__description {
  width: calc(100% - 2rem);
  margin: 1rem;
  padding-top: 1rem;
  border-top: 3px dashed #222;
  font-family: 'Asap', sans-serif;
  font-size: 18px;
}

.stat-card__share {
  justify-self: end;
  margin: 0 1rem 0.5rem 0;
  font-size: 0.875rem;
}

.stat-card__label {
  font-family: 'Asap', sans-serif;
  font-size: 18px;
  font-weight: bold;
}

/* StatsImpact.vue's info-icon popover trigger: an inline, borderless icon
   button next to the "Environmental impact" heading. */
.info-toggle {
  border: 0;
  background: none;
  padding: 0;
  margin-left: 0.35rem;
  vertical-align: middle;
}

/* Phones only, unlike live: a shorter header (smaller title, group and
   actions on one row), a slimmer RSVP banner and compact stat cards, so the
   page's content starts sooner. Nothing is removed. */
@media (max-width: 767.98px) {
  /* !important to beat the global h1 size, which is itself !important. */
  .event-header h1 {
    font-size: 1.5rem !important;
    line-height: 1.875rem;
  }

  .eh-layout {
    row-gap: 0.5rem;
  }

  /* The group link takes a narrow basis so it shares a row with the
     actions button, and wraps under it when the button is long (French). */
  .eh-group {
    flex: 1 1 10rem;
    min-width: 0;
  }

  .group-avatar {
    width: 36px;
    height: 36px;
  }

  .rsvp-banner {
    padding: 0.5rem 0.75rem;
  }

  .rsvp-banner__row {
    flex-wrap: nowrap !important;
    gap: 0.75rem;
  }

  .rsvp-banner__row .btn {
    flex-shrink: 0;
    max-width: 50%;
    padding: 0.25rem 0.5rem;
    min-height: 44px;
    font-size: 0.875rem;
  }

  .stat-cards--impact {
    grid-template-columns: 1fr 1fr;
    column-gap: 12px;
  }

  .stat-cards--fixed {
    column-gap: 12px;
  }

  .stat-card,
  .stat-card--co2 {
    grid-template-rows: auto;
    margin-top: 0.75rem;
    padding: 0.5rem 0.25rem;
  }

  .stat-card__icon {
    height: 28px;
    margin-top: 0;
  }

  .stat-card__count {
    font-size: 24px;
  }

  .stat-card__label,
  .stat-card__description {
    font-size: 14px;
  }

  .stat-card__description {
    width: calc(100% - 1rem);
    margin: 0.5rem;
    padding-top: 0.5rem;
  }

  .stat-card__share {
    justify-self: center;
    margin: 0;
    min-height: 44px;
  }

  .stat-card.stat-card--primary {
    height: 56px;
  }

  .statsborder {
    margin-top: 0.75rem;
  }

  /* Reads as the items section's own heading. */
  .jump-to-items {
    display: flex;
    align-items: center;
    width: 100%;
    min-height: 44px;
    padding: 0.5rem 0;
    border: 0;
    border-bottom: 1px solid currentColor;
    background: none;
    font-size: 1.25rem;
    font-weight: bold;
    text-align: start;
  }

  .jump-to-items img {
    width: 24px;
  }

  .jump-to-items .jump-to-items__arrow {
    width: 16px;
  }
}
</style>
