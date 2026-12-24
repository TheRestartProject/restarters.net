import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { describe, expect, it } from 'vitest'
import ImpactStats from '../../../app/components/fixometer/ImpactStats.vue'
import en from '../../../i18n/locales/en.json'
import clientEn from '../../../i18n/locales/client-en.json'

function mountComponent(props = {}) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: { ...en, ...clientEn } } })

  return mount(ImpactStats, {
    props: { impactData: null, ...props },
    global: { plugins: [i18n] },
  })
}

function impactData(overrides = {}) {
  return {
    participants: 120,
    hours_volunteered: 8766, // -> 10 years volunteered
    items_fixed: 300,
    waste_powered: 1000,
    waste_unpowered: 500,
    waste_total: 1500,
    co2_powered: 4000,
    co2_unpowered: 2000,
    co2_total: 6000,
    fixed_powered: 200,
    fixed_unpowered: 100,
    total_powered: 250,
    total_unpowered: 150,
    ...overrides,
  }
}

describe('components/fixometer/ImpactStats', () => {
  it('shows a loading state and no stats while loading', () => {
    const wrapper = mountComponent({ loading: true })
    expect(wrapper.find('[data-testid="impact-stats-loading"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="impact-stat-participants"]').exists()).toBe(false)
  })

  it('shows the unavailable state on error or missing data', () => {
    const wrapper = mountComponent({ error: true })
    expect(wrapper.find('[data-testid="impact-stats-unavailable"]').exists()).toBe(true)

    const wrapper2 = mountComponent({ impactData: null })
    expect(wrapper2.find('[data-testid="impact-stats-unavailable"]').exists()).toBe(true)
  })

  it('renders participants and years volunteered (round(10 * hours / 8766) / 10)', () => {
    const wrapper = mountComponent({ impactData: impactData() })
    expect(wrapper.find('[data-testid="impact-stat-participants"]').text()).toContain('120')
    // 10 * 8766 / 8766 / 10 = 1.0
    expect(wrapper.find('[data-testid="impact-stat-years-volunteered"]').text()).toContain('1')
  })

  it('renders waste and co2 rounded to tonnes (value / 1000)', () => {
    const wrapper = mountComponent({ impactData: impactData({ waste_total: 2500, co2_total: 7400 }) })
    expect(wrapper.find('[data-testid="impact-stat-waste"]').text()).toContain('3')
    expect(wrapper.find('[data-testid="impact-stat-co2"]').text()).toContain('7')
  })

  it('shows kilograms on phones when a total is under a tonne, and tonnes from a tonne up', () => {
    const wrapper = mountComponent({ impactData: impactData({ waste_total: 106.4, co2_total: 2300 }) })
    expect(wrapper.find('[data-testid="impact-stat-waste-phone"]').text()).toBe('106 kg')
    expect(wrapper.find('[data-testid="impact-stat-co2-phone"]').text()).toBe('2 tonnes')
  })

  it('renders powered/unpowered fixed item counts', () => {
    const wrapper = mountComponent({ impactData: impactData({ fixed_powered: 42, fixed_unpowered: 7 }) })
    expect(wrapper.find('[data-testid="impact-stat-powered"]').text()).toContain('42')
    expect(wrapper.find('[data-testid="impact-stat-unpowered"]').text()).toContain('7')
  })

  it('shows the co2 equivalent comparison only when there is a non-zero co2 figure', () => {
    const wrapper = mountComponent({ impactData: impactData({ co2_total: 6000 }) })
    expect(wrapper.find('[data-testid="impact-stat-co2-equivalent"]').exists()).toBe(true)

    const wrapperZero = mountComponent({ impactData: impactData({ co2_total: 0 }) })
    expect(wrapperZero.find('[data-testid="impact-stat-co2-equivalent"]').exists()).toBe(false)
  })

  it('renders events held and items seen', () => {
    const wrapper = mountComponent({ impactData: impactData({ events: 1234, total_items: 56789 }) })
    expect(wrapper.find('[data-testid="impact-stat-events"]').text()).toContain('1,234')
    expect(wrapper.find('[data-testid="impact-stat-items-seen"]').text()).toContain('56,789')
  })

  it('links to further reports only when given an address', () => {
    expect(mountComponent({ impactData: impactData() }).find('[data-testid="impact-stats-reporting-link"]').exists()).toBe(false)

    const link = mountComponent({ impactData: impactData(), reportingUrl: 'https://reports.example.org/all' })
      .find('[data-testid="impact-stats-reporting-link"]')
    expect(link.attributes('href')).toBe('https://reports.example.org/all')
    expect(link.attributes('rel')).toContain('noopener')
  })
})
