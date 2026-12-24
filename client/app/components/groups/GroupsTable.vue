<script setup>
import { computed, ref, watch } from 'vue'
import { sortAriaValue, sortHintKey } from '../../composables/useSortAria.js'
import { useI18n } from 'vue-i18n'
import { useGroupRole } from '../../composables/useGroupRole.js'
import { useUploadedImageUrl } from '../../composables/useUploadedImageUrl.js'
import GroupJoinButton from './GroupJoinButton.vue'
import GroupsTableFilters from './GroupsTableFilters.vue'
import { matchesGroupFilters } from '../../utils/groupFilter.js'

// Sortable groups table shared by /group (mine), /group/nearby, /group/all
// and /group/map (resources/js/components/GroupsTable.vue is the functional
// spec - column set, icon-only headers and sort behaviour, not just markup).
//
// Rows are pre-normalised by the page: {id, name, archivedAt, role, image,
// tags, location: {location, country} | null, hosts, restarters,
// nextEvent: {start} | null, isMember}. Any optional field may be
// null/undefined (e.g. All Groups rows only get location/hosts/restarters/
// nextEvent once GroupsStore#fetchDetails has hydrated them - see
// stores/groups.js and docs/nuxt-migration/api-gaps.md).
const props = defineProps({
  groups: {
    type: Array,
    default: () => [],
  },
  optionalColumns: {
    type: Object,
    default: () => ({ location: true, next_event: true }),
  },
  showRole: {
    type: Boolean,
    default: false,
  },
  // Tag badges under the group name (legacy: Administrator/NetworkCoordinator
  // only, gated by the page - GET /api/v2/groups/{id}'s `tags` is already
  // filtered server-side to what the caller's role may see).
  showTags: {
    type: Boolean,
    default: false,
  },
  // Tag options for the filter bar, when not the role-filtered list (see
  // GroupsTableFilters.vue).
  filterTags: {
    type: Array,
    default: null,
  },
  // Develop's list has no per-row follow button ("the follow button on every
  // row invites following groups you haven't read about"): following belongs
  // on the group's own page. Opt in for any page that wants one.
  showJoin: {
    type: Boolean,
    default: false,
  },
  // GroupsTable.vue's `approve` (develop): swaps the join column for an amber
  // "requires moderation" cell linking to the group's edit page. develop's
  // GroupsRequiringModeration is nothing but a fetching wrapper around
  // <GroupsTable :groups approve />, so the moderation queue gets this whole
  // table for free - panel, icon column headers, sorting. Ours previously
  // hand-rolled a separate plain-text-header table for it and lost all three.
  approve: {
    type: Boolean,
    default: false,
  },
  // Optional row<->marker hover linking for /group/map (GroupMap.vue): the
  // id whose row/pin should be highlighted, and update:hoveredId to report
  // back which row the pointer is over. Unused (stays null, no visual
  // effect) by /group and /group/all - resources/js/components/
  // GroupMapAndList.vue's hover.sync between GroupMap and GroupsTable is
  // the functional spec (Neil's PR feedback there: hovering a pin
  // highlights the matching row, and vice versa).
  hoveredId: {
    type: Number,
    default: null,
  },
  // Show the name/location/country/tags filter bar (GroupsTableFilters.vue).
  showFilters: {
    type: Boolean,
    default: false,
  },
  // Which column the table is sorted by before the user clicks any header -
  // /group/map passes 'distance' so the list opens nearest-first.
  initialSortKey: {
    type: String,
    default: 'name',
  },
  // Show the first PAGE_SIZE groups and a button that reveals the rest, for pages with more below the list (the
  // network page, develop #918).
  showAllButton: {
    type: Boolean,
    default: false,
  },
})

const PAGE_SIZE = 25

const emit = defineEmits(['update:hoveredId', 'update:filters'])

const { t, locale } = useI18n()
const { roleLabelKey, roleVariant } = useGroupRole()
const { uploadedImageUrl } = useUploadedImageUrl()

const DEFAULT_PROFILE = '/images/placeholder-avatar.webp'

function imageSrc(row) {
  return uploadedImageUrl(row.image) || DEFAULT_PROFILE
}

const sortKey = ref(props.initialSortKey)
const sortDesc = ref(false)

const filters = ref({ name: '', tags: [] })

function matchesFilters(row) {
  return matchesGroupFilters(row, filters.value)
}

// Tell the page, so filtering moves the map's pins rather than only shortening
// the list underneath them.
function onFilters(value) {
  filters.value = value
  emit('update:filters', value)
}

const filteredGroups = computed(() => (props.showFilters ? props.groups.filter(matchesFilters) : props.groups))

function sortBy(key) {
  if (sortKey.value === key) {
    sortDesc.value = !sortDesc.value
  } else {
    sortKey.value = key
    sortDesc.value = false
  }
}

function compareNullableNumber(a, b) {
  if (a == null && b == null) return 0
  if (a == null) return 1
  if (b == null) return -1
  return a - b
}

function nextEventTime(row) {
  return row.nextEvent?.start ? new Date(row.nextEvent.start).getTime() : null
}

const sortedGroups = computed(() => {
  const rows = [...filteredGroups.value]
  const dir = sortDesc.value ? -1 : 1

  rows.sort((a, b) => {
    let result

    switch (sortKey.value) {
      case 'location':
        result = (a.location?.location || '').localeCompare(b.location?.location || '')
        break
      case 'hosts':
        result = compareNullableNumber(a.hosts, b.hosts)
        break
      case 'restarters':
        result = compareNullableNumber(a.restarters, b.restarters)
        break
      case 'next_event':
        result = compareNullableNumber(nextEventTime(a), nextEventTime(b))
        break
      case 'distance':
        // Unplaceable groups sit last whichever way the column is sorted.
        if (a.distance == null || b.distance == null) {
          result = compareNullableNumber(a.distance, b.distance)
          return result !== 0 ? result : (a.name || '').localeCompare(b.name || '')
        }
        result = a.distance - b.distance
        break
      default:
        result = (a.name || '').localeCompare(b.name || '')
    }

    // Equal (or both unplaceable) rows fall back to name order, so the order
    // is stable and predictable whatever the primary column.
    if (result === 0 && sortKey.value !== 'name') {
      return (a.name || '').localeCompare(b.name || '')
    }

    return result * dir
  })

  return rows
})

const shown = ref(PAGE_SIZE)

const visibleGroups = computed(() => (props.showAllButton ? sortedGroups.value.slice(0, shown.value) : sortedGroups.value))

// A different set of groups (the map moved, or the filters changed) starts the list again from the top.
watch(
  () => filteredGroups.value.map((g) => g.id).join(','),
  () => {
    shown.value = PAGE_SIZE
  }
)

function dateLabel(iso) {
  return new Date(iso).toLocaleDateString(locale.value, { day: 'numeric', month: 'short', year: 'numeric' })
}

// Same rounding as PR 887's GroupsTable.distance(): tenths close up, whole
// kilometres beyond, where the decimal is noise.
function distanceLabel(km) {
  if (km == null) return ''
  const rounded = km < 5 ? Math.round(km * 10) / 10 : Math.round(km)
  return `${rounded} km`
}

// Current sort state, announced from the <th> where ARIA honours it.
const sortAria = (key) => sortAriaValue(key, sortKey.value, sortDesc.value)

// What a click will do next, announced on the control itself.
const sortHint = (key) => t(sortHintKey(key, sortKey.value, sortDesc.value))

function sortCaretClass(key) {
  // Every column is sortable. Legacy (bootstrap-vue's b-table) shows a
  // paired up/down arrow glyph next to every sortable header, darkening
  // whichever direction is currently active; render the same paired
  // up+down carets here (the .sort-carets/.sort-caret markup/styles below)
  // rather than a single directional triangle, and darken the resolved
  // direction - a CSS caret rather than a unicode character embedded in
  // the (icon-only, gap #4) header label.
  if (sortKey.value !== key) return ''
  return sortDesc.value ? 'sort-carets--desc' : 'sort-carets--asc'
}
</script>

<template>
  <div data-testid="groups-table">
    <GroupsTableFilters
      v-if="showFilters"
      :show-tags="showTags"
      :tags="filterTags"
      @update:filters="onFilters"
    />
    <table class="table groups-table">
      <thead>
        <!-- Legacy's b-table hides the whole header row below md
             (thead-tr-class="d-none d-md-table-row") rather than
             collapsing individual headers - below md there's no sortable
             header row at all, only the row-per-group list. -->
        <tr class="groups-table-head-row">
          <th class="groups-table-photo-col">
            <span class="visually-hidden">{{ t('groups.group_image') }}</span>
          </th>
          <th :aria-sort="sortAria('name')">
            <button
              type="button"
              class="sort-header"
              :aria-label="t('groups.groups_name')"
              data-testid="groups-table-sort-name"
              @click="sortBy('name')"
            >
              <span class="visually-hidden">{{ sortHint('name') }}</span>
              <img src="/icons/group_name_ico.svg" alt="" class="col-icon">
              <span class="sort-carets" :class="sortCaretClass('name')" aria-hidden="true">
                <span class="sort-caret sort-caret--up" />
                <span class="sort-caret sort-caret--down" />
              </span>
            </button>
          </th>
          <!-- Location is not a sortable b-table field in develop (fields:
               [{ key: 'location', label: 'Location', tdClass: "hidecell",
               thClass: "hidecell" }] has no `sortable: true`, unlike
               group_name/hosts/restarters/next_event) - plain header, no
               sort button/caret/aria-sort. -->
          <th v-if="optionalColumns.location">
            <span class="visually-hidden">{{ t('client.groups.column_location') }}</span>
            <img src="/icons/map_marker_ico.svg" alt="" class="col-icon">
          </th>
          <!-- No icon exists for distance; a literal "km" reads like the
               A-Z name header does. -->
          <th v-if="optionalColumns.distance" :aria-sort="sortAria('distance')">
            <button
              type="button"
              class="sort-header"
              :aria-label="t('client.groups.column_distance')"
              data-testid="groups-table-sort-distance"
              @click="sortBy('distance')"
            >
              <span class="visually-hidden">{{ sortHint('distance') }}</span>
              <span class="col-icon col-text" aria-hidden="true">km</span>
              <span class="sort-carets" :class="sortCaretClass('distance')" aria-hidden="true">
                <span class="sort-caret sort-caret--up" />
                <span class="sort-caret sort-caret--down" />
              </span>
            </button>
          </th>
          <th v-if="optionalColumns.hosts" :aria-sort="sortAria('hosts')">
            <button
              type="button"
              class="sort-header"
              :aria-label="t('client.groups.column_hosts')"
              data-testid="groups-table-sort-hosts"
              @click="sortBy('hosts')"
            >
              <span class="visually-hidden">{{ sortHint('hosts') }}</span>
              <img src="/icons/user_ico.svg" alt="" class="col-icon col-icon--small">
              <span class="sort-carets" :class="sortCaretClass('hosts')" aria-hidden="true">
                <span class="sort-caret sort-caret--up" />
                <span class="sort-caret sort-caret--down" />
              </span>
            </button>
          </th>
          <th v-if="optionalColumns.restarters" :aria-sort="sortAria('restarters')">
            <button
              type="button"
              class="sort-header"
              :aria-label="t('client.groups.column_restarters')"
              data-testid="groups-table-sort-restarters"
              @click="sortBy('restarters')"
            >
              <span class="visually-hidden">{{ sortHint('restarters') }}</span>
              <img src="/icons/volunteer_ico-thick.svg" alt="" class="col-icon">
              <span class="sort-carets" :class="sortCaretClass('restarters')" aria-hidden="true">
                <span class="sort-caret sort-caret--up" />
                <span class="sort-caret sort-caret--down" />
              </span>
            </button>
          </th>
          <th v-if="optionalColumns.next_event" :aria-sort="sortAria('next_event')">
            <button
              type="button"
              class="sort-header"
              :aria-label="t('client.groups.column_next_event')"
              data-testid="groups-table-sort-next_event"
              @click="sortBy('next_event')"
            >
              <span class="visually-hidden">{{ sortHint('next_event') }}</span>
              <img src="/icons/events_ico.svg" alt="" class="col-icon">
              <span class="sort-carets" :class="sortCaretClass('next_event')" aria-hidden="true">
                <span class="sort-caret sort-caret--up" />
                <span class="sort-caret sort-caret--down" />
              </span>
            </button>
          </th>
          <th v-if="showJoin || approve">
            <span class="visually-hidden">
              {{ approve ? t('networks.moderation.group_requires_moderation') : t('groups.join_group_button') }}
            </span>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="row in visibleGroups"
          :key="row.id"
          :data-testid="`group-row-${row.id}`"
          :class="{ 'group-row-hovered': hoveredId === row.id }"
          @mouseenter="emit('update:hoveredId', row.id)"
          @mouseleave="emit('update:hoveredId', null)"
        >
          <td class="groups-table-photo-col">
            <img :src="imageSrc(row)" alt="" class="group-photo" :data-testid="`group-row-photo-${row.id}`">
          </td>
          <td>
            <NuxtLink :to="`/group/view/${row.id}`" :data-testid="`group-row-link-${row.id}`">
              {{ row.name }}
            </NuxtLink>
            <div>
              <BBadge
                v-if="showRole && roleLabelKey(row.role)"
                :variant="roleVariant(row.role)"
                class="me-1"
                :data-testid="`group-row-role-${row.id}`"
              >
                {{ t(roleLabelKey(row.role)) }}
              </BBadge>
              <BBadge
                v-if="row.archivedAt"
                variant="secondary"
                pill
                :title="t('groups.archived_group_title', { date: row.archivedAt })"
                :data-testid="`group-row-archived-${row.id}`"
              >
                {{ t('groups.archived_group') }}
              </BBadge>
            </div>
            <div v-if="showTags && row.tags && row.tags.length" class="mt-1" :data-testid="`group-row-tags-${row.id}`">
              <BBadge
                v-for="tag in row.tags"
                :key="tag.id"
                variant="secondary"
                class="me-1 tag-badge"
              >
                {{ tag.tag_name ?? tag.name }}
              </BBadge>
            </div>
          </td>
          <td v-if="optionalColumns.location" class="hidecell">
            <template v-if="row.location">
              {{ row.location.location }}
              <span v-if="row.location.country" class="text-muted small">{{ row.location.country }}</span>
            </template>
          </td>
          <td v-if="optionalColumns.distance" class="hidecell text-nowrap" :data-testid="`group-row-distance-${row.id}`">
            {{ distanceLabel(row.distance) }}
          </td>
          <td v-if="optionalColumns.hosts" class="hidecell" :data-testid="`group-row-hosts-${row.id}`">
            {{ row.hosts ?? '' }}
          </td>
          <td v-if="optionalColumns.restarters" class="hidecell" :data-testid="`group-row-restarters-${row.id}`">
            {{ row.restarters ?? '' }}
          </td>
          <td v-if="optionalColumns.next_event" class="hidecell" :data-testid="`group-row-next-event-${row.id}`">
            <template v-if="row.nextEvent">{{ dateLabel(row.nextEvent.start) }}</template>
            <template v-else>{{ t('groups.upcoming_none_planned') }}</template>
          </td>
          <td v-if="approve" class="cell-warning p-2">
            <NuxtLink :to="`/group/edit/${row.id}`" :data-testid="`groups-table-moderate-${row.id}`">
              {{ t('networks.moderation.group_requires_moderation') }}
            </NuxtLink>
          </td>
          <td v-else-if="showJoin">
            <GroupJoinButton :group-id="row.id" :group-name="row.name" :is-member="!!row.isMember" />
          </td>
        </tr>
      </tbody>
    </table>
    <div v-if="showAllButton && shown < sortedGroups.length" class="text-center mt-2">
      <button type="button" class="btn btn-link groups-show-all" data-testid="groups-show-all" @click="shown = Infinity">
        {{ t('groups.show_all_groups', { total: sortedGroups.length }) }}
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
// Legacy's .hidecell (resources/js/components/GroupsTable.vue's SCSS):
// location/hosts/restarters/next_event are hidden below md and shown as
// table cells at md+, regardless of which optional columns a given page
// has opted into via optionalColumns - that prop controls whether a column
// exists on this page at all (a separate, Nuxt-side data-availability
// concern - docs/nuxt-migration/api-gaps.md), this controls the same
// column's responsiveness once it does. Without this, all opted-in columns
// rendered at every width, overflowing a 390px viewport and running
// together illegibly (mobile parity pass).
.hidecell {
  display: none;

  @media (min-width: 768px) {
    display: table-cell;
  }
}

// Legacy hides the whole header row below md (thead-tr-class="d-none
// d-md-table-row") rather than collapsing individual headers - see the
// template's own comment above this row.
.groups-table-head-row {
  display: none;

  @media (min-width: 768px) {
    display: table-row;
  }
}

.sort-header {
  display: inline-flex;
  align-items: center;
  background: none;
  border: 0;
  padding: 0;
  font-weight: bold;
  cursor: pointer;
}

.col-icon {
  width: 30px;
  height: 30px;
}

.col-icon--small {
  width: 25px;
  height: 25px;
}

// Text stand-in for a column icon (the distance header's "km") - same box
// as .col-icon so the header row stays aligned.
.col-text {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-weight: bold;
  text-transform: uppercase;
}

// Paired up/down carets, matching legacy's b-table sortable-header icon
// (both arrows always shown; the active direction darkens, the other stays
// muted) rather than a single directional triangle.
.sort-carets {
  display: inline-flex;
  flex-direction: column;
  justify-content: center;
  margin-left: 4px;
  vertical-align: middle;
}

.sort-caret {
  display: block;
  width: 0;
  height: 0;
  border-left: 4px solid transparent;
  border-right: 4px solid transparent;
}

.sort-caret--up {
  border-bottom: 5px solid #adb5bd;
  margin-bottom: 2px;
}

.sort-caret--down {
  border-top: 5px solid #adb5bd;
}

.sort-carets--asc .sort-caret--up {
  border-bottom-color: var(--rs-black);
}

.sort-carets--desc .sort-caret--down {
  border-top-color: var(--rs-black);
}

.groups-table-photo-col {
  width: 90px;
}

.group-photo {
  width: 50px;
  height: 50px;
  object-fit: cover;
  border: 1px solid var(--rs-edge-black);
}

.tag-badge {
  font-size: 0.75rem;
  font-weight: normal;
  padding: 0.2em 0.5em;
}

.group-row-hovered {
  background-color: var(--bs-tertiary-bg, #f8f9fa);
}
</style>
