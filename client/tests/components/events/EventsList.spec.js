import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { beforeEach, describe, expect, it } from 'vitest'
import EventsList from '../../../app/components/events/EventsList.vue'
import EventCard from '../../../app/components/events/EventCard.vue'
import en from '../../../i18n/locales/en.json'
import clientEn from '../../../i18n/locales/client-en.json'

const NuxtLinkStub = { props: ['to'], template: '<a :href="to"><slot /></a>' }
const BBadgeStub = { template: '<span v-bind="$attrs"><slot /></span>' }
const BButtonStub = { template: '<button v-bind="$attrs"><slot /></button>' }

const EVENTS = [
  {
    id: 1,
    title: 'Event One',
    start: '2026-08-01T10:00:00Z',
    end: '2026-08-01T12:00:00Z',
    timezone: 'Europe/London',
    attending: false,
    group: { id: 5, name: 'Group Five' },
  },
  {
    id: 2,
    title: 'Event Two',
    start: '2026-08-02T10:00:00Z',
    end: '2026-08-02T12:00:00Z',
    timezone: 'Europe/London',
    attending: false,
    group: { id: 6, name: 'Group Six' },
  },
]

function mountComponent(props = {}) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: { ...en, ...clientEn } } })

  return mount(EventsList, {
    props,
    global: {
      plugins: [i18n],
      stubs: { NuxtLink: NuxtLinkStub, BBadge: BBadgeStub, BButton: BButtonStub },
    },
  })
}

describe('components/events/EventsList', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('shows a loading skeleton and no items/empty state while loading', () => {
    const wrapper = mountComponent({ loading: true, events: EVENTS })

    expect(wrapper.find('[data-testid="events-list-loading"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="events-list-items"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="events-list-empty"]').exists()).toBe(false)
  })

  it('shows the empty message when there are no events', () => {
    const wrapper = mountComponent({ events: [], emptyMessage: 'Nothing here' })

    expect(wrapper.find('[data-testid="events-list-empty"]').text()).toBe('Nothing here')
    expect(wrapper.find('[data-testid="events-list-items"]').exists()).toBe(false)
  })

  it('renders one EventCard per event', () => {
    const wrapper = mountComponent({ events: EVENTS })

    expect(wrapper.find('[data-testid="event-card-1"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="event-card-2"]').exists()).toBe(true)
  })

  it('marks a card as hosting only when its group id is in hostedGroupIds', () => {
    const wrapper = mountComponent({ events: EVENTS, hostedGroupIds: [5] })

    const cards = wrapper.findAllComponents(EventCard)
    expect(cards[0].props('hosting')).toBe(true)
    expect(cards[1].props('hosting')).toBe(false)
  })

  // GroupEventScrollTable.vue's head(invited)/head(volunteers) icon titles -
  // distinct keys per column, not both reusing groups.volunteers.
  it('titles the invited/volunteers column icons with the long-form develop keys, not both groups.volunteers', () => {
    const wrapper = mountComponent({ events: EVENTS, past: false })
    const icons = wrapper.findAll('thead img')

    expect(icons[1].attributes('title')).toBe(en.groups.volunteers_invited)
    expect(icons[2].attributes('title')).toBe(en.groups.volunteers_confirmed)
  })

  // GroupEventScrollTable.vue's head(participants_count)/head(volunteers_count)/
  // head(fixed_devices)/head(repairable_devices)/head(dead_devices) icon titles.
  it('titles the past-bucket column icons with the long-form develop keys', () => {
    const wrapper = mountComponent({ events: EVENTS, past: true })
    const icons = wrapper.findAll('thead img')

    expect(icons[1].attributes('title')).toBe(en.groups.participants_attended)
    expect(icons[2].attributes('title')).toBe(en.groups.volunteers_attended)
    expect(icons[2].attributes('src')).toBe('/icons/volunteer_ico-thick.svg')
    expect(icons[5].attributes('title')).toBe(en.groups.fixed_items)
    expect(icons[6].attributes('title')).toBe(en.groups.repairable_items)
    expect(icons[7].attributes('title')).toBe(en.groups.end_of_life_items)
  })

  // GroupEventScrollTable.vue (the group page) sorts by date, title and the
  // number columns; the /party pages never did.
  describe('sortable', () => {
    const order = (wrapper) => wrapper.findAll('tbody tr').map((row) => row.attributes('data-testid'))

    it('has no sort controls unless asked', () => {
      const wrapper = mountComponent({ events: EVENTS })

      expect(wrapper.find('[data-testid="events-list-sort-date"]').exists()).toBe(false)
    })

    it('starts in the order given, flips on the date header, and sorts a new column ascending', async () => {
      const events = [
        { ...EVENTS[0], title: 'Zebra', stats: { invited: 9 } },
        { ...EVENTS[1], title: 'Aardvark', stats: { invited: 1 } },
      ]
      const wrapper = mountComponent({ events, sortable: true })

      expect(order(wrapper)).toEqual(['event-card-1', 'event-card-2'])
      expect(wrapper.find('[data-testid="events-list-sort-date"]').attributes('aria-sort')).toBe('ascending')

      await wrapper.find('[data-testid="events-list-sort-date"]').trigger('click')
      expect(order(wrapper)).toEqual(['event-card-2', 'event-card-1'])

      await wrapper.find('[data-testid="events-list-sort-title"]').trigger('click')
      expect(order(wrapper)).toEqual(['event-card-2', 'event-card-1'])
      expect(wrapper.find('[data-testid="events-list-sort-title"]').attributes('aria-sort')).toBe('ascending')
      expect(wrapper.find('[data-testid="events-list-sort-date"]').attributes('aria-sort')).toBe('none')

      await wrapper.find('[data-testid="events-list-sort-invited"]').trigger('click')
      expect(order(wrapper)).toEqual(['event-card-2', 'event-card-1'])
      await wrapper.find('[data-testid="events-list-sort-invited"]').trigger('click')
      expect(order(wrapper)).toEqual(['event-card-1', 'event-card-2'])
    })

    describe('on a phone, where one list stands in for the headers', () => {
      const values = (wrapper) => wrapper.findAll('[data-testid="events-list-phone-sort-key"] option').map((o) => o.element.value)
      const headers = (wrapper) =>
        wrapper.findAll('th[data-testid^="events-list-sort-"]').map((th) => th.attributes('data-testid').replace('events-list-sort-', ''))

      it.each([false, true])('offers every column that can be sorted (past: %s)', (past) => {
        const wrapper = mountComponent({ events: EVENTS, sortable: true, past })

        expect(values(wrapper)).toEqual(headers(wrapper))
      })

      it('sorts by the column chosen, and its button turns the order round', async () => {
        const events = [
          { ...EVENTS[0], title: 'Aardvark' },
          { ...EVENTS[1], title: 'Zebra' },
        ]
        const wrapper = mountComponent({ events, sortable: true })

        await wrapper.find('[data-testid="events-list-phone-sort-key"]').setValue('title')
        expect(order(wrapper)).toEqual(['event-card-1', 'event-card-2'])

        await wrapper.find('[data-testid="events-list-phone-sort-direction"]').trigger('click')
        expect(order(wrapper)).toEqual(['event-card-2', 'event-card-1'])
      })

      it('starts a newly chosen column in ascending order, as its header does', async () => {
        const events = [
          { ...EVENTS[0], title: 'Aardvark' },
          { ...EVENTS[1], title: 'Zebra' },
        ]
        const wrapper = mountComponent({ events, sortable: true, past: true })

        await wrapper.find('[data-testid="events-list-phone-sort-key"]').setValue('title')

        expect(order(wrapper)).toEqual(['event-card-1', 'event-card-2'])
      })

      it('is there only for a list that can be sorted and has something in it', () => {
        const shown = (props) => mountComponent(props).find('[data-testid="events-list-phone-sort"]').exists()

        expect(shown({ events: EVENTS })).toBe(false)
        expect(shown({ events: [], sortable: true })).toBe(false)
      })
    })

    it('starts past events most recent first', () => {
      const wrapper = mountComponent({ events: [EVENTS[1], EVENTS[0]], sortable: true, past: true })

      expect(order(wrapper)).toEqual(['event-card-2', 'event-card-1'])
      expect(wrapper.find('[data-testid="events-list-sort-date"]').attributes('aria-sort')).toBe('descending')
    })

    it('puts events without a figure last either way', async () => {
      const events = [{ ...EVENTS[0] }, { ...EVENTS[1], stats: { invited: 0 } }]
      const wrapper = mountComponent({ events, sortable: true })

      await wrapper.find('[data-testid="events-list-sort-invited"]').trigger('click')
      expect(order(wrapper)).toEqual(['event-card-2', 'event-card-1'])
      await wrapper.find('[data-testid="events-list-sort-invited"]').trigger('click')
      expect(order(wrapper)).toEqual(['event-card-2', 'event-card-1'])
    })
  })

  it('leaves out the group name when showGroup is off', () => {
    const wrapper = mountComponent({ events: EVENTS, showGroup: false })

    expect(wrapper.find('[data-testid="event-card-group-1"]').exists()).toBe(false)
  })

  it('passes on attendance changes from its rows', () => {
    const wrapper = mountComponent({ events: EVENTS })

    wrapper.findComponent({ name: 'EventCard' }).vm.$emit('attendance', { id: 1, attending: true })

    expect(wrapper.emitted('attendance')).toEqual([[{ id: 1, attending: true }]])
  })
})
