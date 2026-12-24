import moment from 'moment'

// "today at 10:32" or "on Tue 9 Dec at 10:32", in the language of the page.
// moment's locale follows the app's (plugins/moment-locale.client.js).
export function formatWhen(t, timestamp) {
  const when = moment(timestamp)
  const time = when.format('HH:mm')

  if (when.isSame(moment(), 'day')) {
    return t('client.offline.when.today', { time })
  }

  return t('client.offline.when.date', { date: when.format('ddd D MMM'), time })
}
