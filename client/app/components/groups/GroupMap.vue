<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { LMap, LTileLayer } from '@vue-leaflet/vue-leaflet'
import { Geocoder, geocoders } from 'leaflet-control-geocoder'
// The control builds its "nothing found" element at init; this stylesheet is
// what keeps it hidden until a search actually fails (and styles the
// button) - ported from resources/js/components/GroupMap.vue's own comment.
import 'leaflet-control-geocoder/dist/Control.Geocoder.css'
import 'leaflet/dist/leaflet.css'
import 'leaflet.markercluster/dist/MarkerCluster.css'
// MarkerCluster.Default.css (the green/yellow/orange discs) is deliberately
// NOT imported: the bubbles use the restart-style .group-cluster classes
// below instead, via clusterIcon.
// Side-effecting: sets window.L before leaflet.markercluster (which reads it
// as a bare global) is imported - see the file's own comment.
import L from '../../utils/leafletGlobal.js'
import 'leaflet.markercluster'
import { LEAFLET_ATTRIBUTION, MAP_CLUSTER_RADIUS, MAX_MAP_ZOOM, MIN_MAP_ZOOM } from '../../utils/mapConstants.js'
import { useLeafletTiles } from '../../composables/useLeafletTiles.js'

import { boundingBoxFor, filterMappableGroups, hasLocation as computeHasLocation, idsInBounds, markerClassName, nearestGroups, separateIdenticalLocations } from '../../composables/useGroupMapGeometry.js'
import { buildPlaceSearchGeocoder, PLACE_LAYERS } from '../../utils/placeSearchGeocoder.js'
import { useLeafletUnmountGuard } from '../../composables/useLeafletUnmountGuard.js'

const leafletTiles = useLeafletTiles()

// Leaflet map for /group/map: clustering pins from the names index (drawn
// for every non-archived group up front - see stores/groups.js's B7 doc
// comment) plus a Photon place-search box. resources/js/components/
// GroupMap.vue (+ GroupMarker.vue for the icon/hover rules) is the
// functional spec; see that file and useGroupMapGeometry.js for what's
// ported 1:1 vs simplified. Deliberate deviations:
//  - Where the map opens: legacy's GroupController::nearby()/mine() worked
//    out a bounding box server-side. Here the page (pages/group/map.vue)
//    derives the same three cases from the profile and the names index:
//    `yourLat`/`yourLng` (the user's own point: frame the five nearest
//    groups), `initialBounds` (a box round the groups in their country when
//    that's all they've set), or neither (frame every group).
//  - Marker click: opens develop's GroupInfoModal (next event + Go to group,
//    PR 887 / RES-1995). Markers here are plain Leaflet layers (imperative,
//    for clustering - vue-leaflet has no cluster-aware child component), so a
//    Vue modal isn't reachable from inside the click handler directly; the
//    handler emits `select` with the group id instead, and the page renders
//    GroupInfoModal for it (components/groups/GroupInfoModal.vue).
const props = defineProps({
  // Below this many groups, draw every pin rather than clustering (live's
  // GroupMap.vue minCluster, default 10).
  minCluster: {
    type: Number,
    default: 10,
  },
  // Names-index entries: {id, name, lat, lng, network_ids, ...}.
  groups: {
    type: Array,
    default: () => [],
  },
  // [[southLat, westLng], [northLat, eastLng]], or null (see doc comment).
  initialBounds: {
    type: Array,
    default: null,
  },
  minZoom: {
    type: Number,
    default: MIN_MAP_ZOOM,
  },
  maxZoom: {
    type: Number,
    default: MAX_MAP_ZOOM,
  },
  network: {
    type: Number,
    default: null,
  },
  // Ids the current user is a member of, for the "your groups" green pin -
  // best-effort, same memberIds gap noted throughout stores/groups.js.
  yourGroupIds: {
    type: Array,
    default: () => [],
  },
  hoveredId: {
    type: Number,
    default: null,
  },
  // The user's own point (profile lat/lng). When set the map opens on the five
  // groups nearest it; a box round their country (initialBounds) would land
  // somewhere arbitrary in the middle of it, so it only applies without one.
  yourLat: {
    type: Number,
    default: null,
  },
  yourLng: {
    type: Number,
    default: null,
  },
  // Shown in the place-search box, so it is clear the map has already been
  // searched for the user rather than looking untouched.
  yourArea: {
    type: String,
    default: '',
  },
  // Bumped by the parent when the user changes a filter, to ask the map to
  // frame what it is now showing. Watching the group list instead would move
  // the map whenever rows are hydrated, yanking it from wherever the user had
  // panned to.
  frameRequest: {
    type: Number,
    default: 0,
  },
})

useLeafletUnmountGuard()

const emit = defineEmits(['update:groupIdsInBounds', 'update:hoveredId', 'select', 'searched', 'update:centre'])

const { t } = useI18n()

const mapOptions = {
  zoomControl: true,
  dragging: true,
  touchZoom: true,
  // User feedback: with this off, the wheel scrolled the page instead of
  // zooming the map, and people couldn't work out how to zoom.
  scrollWheelZoom: true,
  bounceAtZoomLimits: true,
}

const mappableGroups = computed(() => filterMappableGroups(props.groups, props.network))
const hasLocationValue = computed(() => computeHasLocation(props.initialBounds))
const hasUserPoint = computed(
  () => props.yourLat !== null && props.yourLng !== null && !Number.isNaN(+props.yourLat) && !Number.isNaN(+props.yourLng)
)

const containerEl = ref(null)

// Without a box to frame, start on the whole world, so that the map always has
// a view - one with no groups to frame (a network whose groups have no
// location) would otherwise have none, and nothing could ask what's in view.
const WORLD_CENTRE = [20, 0]
const startView = computed(() => (props.initialBounds ? {} : { center: WORLD_CENTRE, zoom: Math.max(props.minZoom, 2) }))
let mapObject = null
let clusterGroup = null
let plainGroup = null
let resizeObserver = null
let zoomedToGroups = false
let moved = false
const markersById = new Map()

// The pin shares the cluster bubble's restart style - black border, white
// inner (PR 887 user feedback; it was the stock blue Leaflet teardrop). An
// inline-SVG divIcon rather than an image, so the follow/hover states
// recolour the fill directly instead of hue-rotating a PNG.
function buildIcon(className) {
  return L.divIcon({
    html:
      '<svg viewBox="0 0 30 42" width="30" height="42" aria-hidden="true">' +
      '<path d="M15 1.5C7.8 1.5 2 7.3 2 14.5c0 9.5 13 26 13 26s13-16.5 13-26C28 7.3 22.2 1.5 15 1.5z"/>' +
      '<circle cx="15" cy="14.5" r="4.5"/>' +
      '</svg>',
    // Anchor the tip of the teardrop to the coordinate, not its corner.
    iconSize: [30, 42],
    iconAnchor: [15, 42],
    popupAnchor: [0, -42],
    // Measured from the anchor (the tip), so the tooltip clears the pin head.
    tooltipAnchor: [0, -42],
    className,
  })
}

// The bubble indicates how many groups it holds: bigger and more saturated
// for larger clusters (user feedback - a flat wall of identical bubbles
// gave no sense of where the groups actually are). Same tiers and markup
// as PR 887's clusterIcon.
function clusterIcon(cluster) {
  const count = cluster.getChildCount()

  let tier = 'small'
  let size = 36
  if (count >= 100) {
    tier = 'large'
    size = 56
  } else if (count >= 10) {
    tier = 'medium'
    size = 46
  }

  // Four-figure counts shrink rather than spilling out of the fixed-size bubble.
  const wide = count >= 1000 ? ' group-cluster__count--wide' : ''

  return L.divIcon({
    html: `<div class="group-cluster__count${wide}">${count}</div>`,
    className: `group-cluster group-cluster--${tier}`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  })
}

function iconFor(groupId) {
  return buildIcon(markerClassName(groupId, { hoveredId: props.hoveredId, yourGroupIds: props.yourGroupIds }))
}

function rebuildMarkers() {
  if (!clusterGroup) return

  clusterGroup.clearLayers()
  if (plainGroup) plainGroup.clearLayers()
  markersById.clear()

  // Nudged copies for display only - bounds reporting and zoom framing
  // (idle/zoomToGroups) stay on the groups' real coordinates.
  const markers = separateIdenticalLocations(mappableGroups.value).map((group) => {
    const label = `${group.name} - ${t('groups.marker_title')}`
    const marker = L.marker([group.lat, group.lng], {
      alt: label,
      icon: iconFor(group.id),
    })
    // A Leaflet tooltip, not the native `title` attribute: `title` appears on
    // the browser's own ~1s delay, which can't be tuned.
    marker.bindTooltip(label, { direction: 'top', opacity: 0.95 })
    // Imperative Leaflet marker -> Vue: a click emits `select` with the id,
    // which the page turns into a GroupInfoModal (next event + Go to group),
    // replacing develop's marker popup with PR 887's modal (RES-1995).
    marker.on('click', () => emit('select', group.id))
    marker.on('mouseover', () => emit('update:hoveredId', group.id))
    marker.on('mouseout', () => emit('update:hoveredId', null))
    markersById.set(group.id, marker)
    return marker
  })

  // Live's GroupMap.vue (minCluster = 10) draws every pin as-is below this
  // many groups and only clusters from 10 up.
  if (markers.length < props.minCluster) {
    if (!plainGroup) {
      plainGroup = L.layerGroup()
      mapObject.addLayer(plainGroup)
    }
    markers.forEach((m) => plainGroup.addLayer(m))
  } else {
    clusterGroup.addLayers(markers)
  }
}

// Leaflet can't say what's in view until the map has a centre and zoom:
// getBounds() and getCenter() throw "Set map center and zoom first".
function hasView() {
  return !!mapObject?._loaded
}

function idle() {
  if (!hasView()) return

  const bounds = mapObject.getBounds()
  emit('update:groupIdsInBounds', idsInBounds(mappableGroups.value, bounds))
  emit('update:centre', mapObject.getCenter())

  zoomToGroups()
}

// A filter is an explicit request to see something, so take the map there
// even if the user has panned somewhere else.
function frameShownGroups() {
  if (!mapObject) return

  const box = boundingBoxFor(mappableGroups.value)
  if (!box) return

  const bounds = L.latLngBounds([box.minLat, box.minLng], [box.maxLat, box.maxLng])
  if (bounds.isValid()) mapObject.fitBounds(bounds.pad(0.1))
}

function zoomToGroups() {
  if (!mapObject) return

  // Only zoom once the map has a real size - see refreshSize()'s comment:
  // a 0x0 container (created in a hidden tab) would frame on null island.
  const mapSized = mapObject.getSize().x > 0
  if (zoomedToGroups || !mapSized || !mappableGroups.value.length) {
    return
  }
  zoomedToGroups = true

  // A box round the user's country: show the country as we were given it.
  // Zooming to the groups nearest its centre would land somewhere arbitrary
  // in the middle of the country, near nobody in particular.
  if (!hasUserPoint.value && hasLocationValue.value) {
    mapObject.fitBounds(props.initialBounds)
    return
  }

  // Frame the five groups closest to the user themselves, not the middle of a
  // bounding box, which would drift away from where they are. With no
  // location at all, frame every group rather than the whole world.
  const framed = hasUserPoint.value
    ? nearestGroups(mappableGroups.value, { lat: +props.yourLat, lng: +props.yourLng }, 5)
    : mappableGroups.value

  const box = boundingBoxFor(framed)
  if (!box) return

  const bounds = L.latLngBounds([box.minLat, box.minLng], [box.maxLat, box.maxLng])
  if (!bounds.isValid()) return

  // fitBounds, not flyToBounds: the animated fly fights a reactive bounds
  // binding and can leave the map mid-animation (ported comment/reasoning
  // from the legacy component, which hit this as a grey-map regression).
  mapObject.fitBounds(bounds.pad(0.1))
}

function refreshSize() {
  if (!mapObject) return

  mapObject.invalidateSize()
  if (!moved) {
    zoomedToGroups = false
    zoomToGroups()
  }
  idle()
}

function onDragEnd() {
  moved = true
  idle()
}

function onReady(mapInstance) {
  mapObject = mapInstance

  if (typeof ResizeObserver !== 'undefined' && containerEl.value) {
    resizeObserver = new ResizeObserver(() => refreshSize())
    resizeObserver.observe(containerEl.value)
  }

  // disableClusteringAtZoom: the identical-location nudge (see
  // separateIdenticalLocations) is only ~tens of px at max zoom, well
  // inside the cluster radius - without this, co-located pins would render
  // as a "2" cluster bubble even at max zoom and never visibly split.
  clusterGroup = L.markerClusterGroup({
    maxClusterRadius: MAP_CLUSTER_RADIUS,
    disableClusteringAtZoom: props.maxZoom,
    iconCreateFunction: clusterIcon,
  })
  mapInstance.addLayer(clusterGroup)
  rebuildMarkers()

  try {
    const photonOptions = {
      // Photon returns several places sharing a name - London in England, in
      // Ontario, in Kentucky - and the state and country are the only things
      // that tell them apart in the dropdown.
      nameProperties: ['name', 'street', 'suburb', 'hamlet', 'town', 'city', 'state', 'country'],
      serviceUrl: 'https://photon.komoot.io/api/',
    }

    const control = new Geocoder({
      placeholder: t('groups.search_place'),
      errorMessage: t('groups.search_nothing_found'),
      defaultMarkGeocode: false,
      // Two Photon queries merged, places first - see placeSearchGeocoder.js
      // for why a plain query can't find boroughs like Haringey.
      geocoder: buildPlaceSearchGeocoder({
        places: new geocoders.Photon({
          ...photonOptions,
          geocodingQueryParams: { layer: PLACE_LAYERS },
        }),
        general: new geocoders.Photon(photonOptions),
      }),
      collapsed: false,
    })

    control.on('markgeocode', (e) => {
      if (e?.geocode?.bbox) {
        // Empty the query box so the dropdown closes.
        control.setQuery('')
        // fitBounds, not flyToBounds: the fly animation arcs out and back,
        // dropping two zoom levels below the destination on a long journey and
        // taking about three seconds over it. Once a place has been picked
        // there is nothing to be learned from watching the trip.
        moved = true
        mapInstance.fitBounds(e.geocode.bbox)
        // Where the search landed, so the page's distance column can anchor
        // to the searched place instead of the user's own location.
        const centre = e.geocode.bbox.getCenter()
        emit('searched', { lat: centre.lat, lng: centre.lng })
      }
    })

    control.addTo(mapInstance)

    // We have already centred the map on the user's area, so show that area in
    // the search box too.
    if (props.yourArea) control.setQuery(props.yourArea)
  } catch (e) {
    // Matches the legacy component's own defensive catch here - usually
    // caused by Leaflet control DOM quirks, not worth failing the map over.
    console.error('Ignore leaflet geocoder exception', e)
  }

  idle()
}

watch(
  mappableGroups,
  (newVal, oldVal) => {
    rebuildMarkers()

    // A filter changes what is drawn without moving the map, so the list that
    // follows the viewport must be told what is now in view.
    if (hasView()) emit('update:groupIdsInBounds', idsInBounds(newVal, mapObject.getBounds()))

    const hadGroups = oldVal && oldVal.length
    const hasGroups = newVal && newVal.length
    if (!hadGroups && hasGroups) {
      zoomToGroups()
    }
  },
  { immediate: true }
)

watch(
  () => props.frameRequest,
  () => frameShownGroups()
)

watch(
  () => props.hoveredId,
  (newId, oldId) => {
    if (!clusterGroup) return
    if (oldId != null && markersById.has(oldId)) {
      markersById.get(oldId).setIcon(iconFor(oldId))
    }
    if (newId != null && markersById.has(newId)) {
      markersById.get(newId).setIcon(iconFor(newId))
    }
  }
)

onBeforeUnmount(() => {
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
})
</script>

<template>
  <div ref="containerEl" class="group-map" data-testid="group-map">
    <LMap
      :min-zoom="minZoom"
      :max-zoom="maxZoom"
      :bounds="initialBounds || undefined"
      :center="startView.center"
      :zoom="startView.zoom"
      :options="mapOptions"
      use-global-leaflet
      style="width: 100%; height: 400px"
      @ready="onReady"
      @moveend="idle"
      @zoomend="idle"
      @dragend="onDragEnd"
    >
      <LTileLayer :url="leafletTiles" :attribution="LEAFLET_ATTRIBUTION" />
    </LMap>
  </div>
</template>

<style scoped lang="scss">
@use '../../assets/css/variables' as *;

.group-map {
  width: 100%;
  /* Leaflet's buttons have a z-index of 1000; kept to the map, or they cover the bottom tabs. */
  isolation: isolate;
}

// Phones: a shorter map, so the first groups in the list show without
// scrolling. It still pans and zooms to filter the list.
@media (max-width: 767.98px) {
  .group-map :deep(.leaflet-container) {
    height: min(40vh, 280px) !important;
  }
}

:deep(.leaflet-control-geocoder) {
  right: 30px;
}

// Belt and braces over the plugin CSS: never show the error element unless
// the control has flagged a failed search.
:deep(.leaflet-control-geocoder-form-no-error) {
  display: none;
}

:deep(.leaflet-control-geocoder-error) {
  display: block;
  padding: 0.375rem 1rem 0.5rem;
  font-size: 0.875rem;
  color: #6c757d;
}

// Restart-style pin (black border, white inner), matching the cluster
// bubbles - same markup and palette as PR 887's GroupMarker/_global.scss.
:deep(.group-pin) {
  background: transparent;
  border: none;
}

:deep(.group-pin svg path) {
  fill: #fff;
  stroke: #000;
  stroke-width: 2;
}

:deep(.group-pin svg circle) {
  fill: #000;
}

// Green for groups you follow, brand red on hover - the same signals the
// old hue-rotated stock pin gave. Palette tokens from _variables.scss.
:deep(.group-pin--yours svg path) {
  fill: $map-pin-yours;
}

:deep(.group-pin--hover svg path) {
  fill: $map-pin-hover;
}

// Cluster bubbles: bigger and more saturated for larger clusters. Sizes are
// set by clusterIcon's iconSize so Leaflet's positioning agrees with them;
// the tint ramps pale yellow -> amber -> the official brand orange with the
// black border throughout (tokens from _variables.scss).
:deep(.group-cluster) {
  border-radius: 50%;
  border: 2px solid #000;
  background-color: #fff;
  color: #000;
  text-align: center;
  font-weight: bold;
  cursor: pointer;
}

:deep(.group-cluster--small) {
  background-color: $map-cluster-small;
}

:deep(.group-cluster--medium) {
  background-color: $map-cluster-medium;
}

:deep(.group-cluster--large) {
  background-color: $map-cluster-large;
}

:deep(.group-cluster__count) {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  // The count sits inside a Leaflet pane, outside the body's font cascade.
  font-family: $font-family-sans-serif; // Asap
  font-size: 16px;
  line-height: 1;
}

// The bubble is a fixed size whatever the count, so shrink four-figure numbers
// rather than letting them spill outside the circle.
:deep(.group-cluster__count--wide) {
  font-size: 12px;
}
</style>
