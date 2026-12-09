import BaseAPI from './BaseAPI.js'

/**
 * /api/v2/networks family (App\Http\Controllers\API\NetworkController,
 * already implemented server-side - design.md §6.2 Phase E task E1;
 * resources/js/components/NetworkPage.vue + resources/views/networks/*
 * are the functional spec). List/get/groups/events/tags/stats are public
 * (no auth:sanctum middleware - routes/api.php); tag create/update/delete
 * require auth (Administrator or network-coordinator-for-this-network,
 * enforced server-side - stores/networks.js's page-level gate mirrors it
 * for UX only, design.md §4.4).
 */
export default class NetworkAPI extends BaseAPI {
  list(params) {
    return this.$get('/api/v2/networks', params)
  }

  // includeStats=false leaves out the network's stats, which are slow to calculate for a large network; fetch them
  // separately with stats().
  get(id, params) {
    return this.$get(`/api/v2/networks/${id}`, params)
  }

  // includeNextEvent/includeDetails/includeStats/includeArchived/group_tag
  // query params (getNetworkGroupsv2). Also honours includeCounts (read
  // directly off the request by GroupSummary#toArray, not documented in
  // getNetworkGroupsv2's own OA annotation but present on every other
  // GroupSummary-returning endpoint - see docs/nuxt-migration/
  // api-gaps.md Phase E) to populate hosts/restarters counts for the
  // network's groups table.
  groups(id, params) {
    return this.$get(`/api/v2/networks/${id}/groups`, params)
  }

  events(id, params) {
    return this.$get(`/api/v2/networks/${id}/events`, params)
  }

  tags(id, params) {
    return this.$get(`/api/v2/networks/${id}/tags`, params)
  }

  createTag(id, payload) {
    return this.$post(`/api/v2/networks/${id}/tags`, payload)
  }

  updateTag(id, tagId, payload) {
    return this.$put(`/api/v2/networks/${id}/tags/${tagId}`, payload)
  }

  deleteTag(id, tagId) {
    return this.$del(`/api/v2/networks/${id}/tags/${tagId}`)
  }

  // The network's stats (getNetworkStatsv2); the group_tag query param narrows them to groups carrying that tag.
  stats(id, params) {
    return this.$get(`/api/v2/networks/${id}/stats`, params)
  }

  // POST /api/v2/networks/{id}/groups - associate groups with the network
  // (NetworkController::associateGroupsv2). Admin/coordinator only.
  associateGroups(id, groupIds) {
    return this.$post(`/api/v2/networks/${id}/groups`, { groups: groupIds })
  }

  // POST /api/v2/networks/{id}/logo - set the network logo from a completed
  // tus upload (NetworkController::uploadLogov2). Admin/coordinator only.
  uploadLogo(id, uploadKey) {
    return this.$post(`/api/v2/networks/${id}/logo`, { upload_key: uploadKey })
  }

  // PATCH /api/v2/networks/{id} - set the reporting dashboard address
  // (NetworkController::updateNetworkv2). Administrator only; a blank
  // reporting_url clears it.
  update(id, payload) {
    return this.$patch(`/api/v2/networks/${id}`, payload)
  }

  // PATCH /api/v2/networks/{id}/theme - the network site's look:
  // {preset?, accent?, highlight?, logo?, groups?}, a null colour removing it
  // (NetworkController::updateThemev2). Administrator or a coordinator of the
  // network. Replies {data: {theme: {...} | null}}.
  updateTheme(id, theme) {
    return this.$patch(`/api/v2/networks/${id}/theme`, theme)
  }
}
