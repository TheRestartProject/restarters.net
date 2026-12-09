import SessionAPI from './SessionAPI.js'
import AuthAPI from './AuthAPI.js'
import GroupAPI from './GroupAPI.js'
import EventAPI from './EventAPI.js'
import DeviceAPI from './DeviceAPI.js'
import UserAPI from './UserAPI.js'
import RoleAPI from './RoleAPI.js'
import NetworkAPI from './NetworkAPI.js'
import DashboardAPI from './DashboardAPI.js'
import MapsAPI from './MapsAPI.js'
import ConfigAPI from './ConfigAPI.js'
import BrandAPI from './BrandAPI.js'
import SkillAPI from './SkillAPI.js'
import GroupTagAPI from './GroupTagAPI.js'
import CategoryAPI from './CategoryAPI.js'
import ModerationAPI from './ModerationAPI.js'
import TalkAPI from './TalkAPI.js'
import AlertsAPI from './AlertsAPI.js'

// An object that behaves like `target`, except that the named methods go to
// whatever `replacement()` returns at the moment of the call (when it has that
// method). The offline layer registers after the API object is built and can
// be switched on or off, so the choice cannot be made once at construction.
function delegating(target, names, replacement) {
  const facade = Object.create(target)

  for (const name of names) {
    facade[name] = (...args) => {
      const other = replacement()
      const owner = other && typeof other[name] === 'function' ? other : target

      return owner[name](...args)
    }
  }

  return facade
}

const methodsOf = (cls) => Object.getOwnPropertyNames(cls.prototype).filter((name) => name !== 'constructor')

/**
 * The plain resource instances: what the offline layer's sender uses, so its
 * requests never go through the waiting list again.
 */
export function createRawApi(config) {
  return {
    session: new SessionAPI(config),
    auth: new AuthAPI(config),
    group: new GroupAPI(config),
    event: new EventAPI(config),
    device: new DeviceAPI(config),
    user: new UserAPI(config),
    role: new RoleAPI(config),
    network: new NetworkAPI(config),
    dashboard: new DashboardAPI(config),
    maps: new MapsAPI(config),
    config: new ConfigAPI(config),
    brand: new BrandAPI(config),
    skill: new SkillAPI(config),
    groupTag: new GroupTagAPI(config),
    category: new CategoryAPI(config),
    moderation: new ModerationAPI(config),
    talk: new TalkAPI(config),
    alerts: new AlertsAPI(config),
  }
}

/**
 * Factory: one instance of each resource class, sharing the same config
 * (base URL + token/locale getters). Consumed by plugins/api.ts, which
 * provides the result as $api.
 *
 * With the offline layer on (config.offline() returns its services),
 * $api.device and $api.event.devices go through the layer's wrapper; every
 * other method is the plain one.
 */
export default (config, raw = createRawApi(config)) => {
  const wrapper = () => config.offline?.()?.deviceApi ?? null

  return {
    ...raw,
    device: delegating(raw.device, methodsOf(DeviceAPI), wrapper),
    event: delegating(raw.event, ['devices'], wrapper),
  }
}
