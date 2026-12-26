const offers = {
  keep: 'Free to keep', timed: 'Free for a limited time', other: 'DLC & more',
  mobile: 'Mobile offer', assets: 'Game development assets', prime: 'Amazon Luna',
  gamepass: 'Game Pass', playstation: 'PlayStation Plus'
}
const stores = new Map(Object.entries({
  steam: 'Steam', epic: 'Epic Games Store', gog: 'GOG', humble: 'Humble Bundle',
  ubi: 'Ubisoft', gplay: 'Google Play', itch: 'itch.io', prime: 'Amazon Luna'
}))
const byPriority = (a, b) => (b.priority ?? 0) - (a.priority ?? 0)

function formatPrice(prices, currency) {
  const available = prices.filter(p => /^[a-z]{3}$/i.test(p.currency) && p.oldValue > 0)
  const price = [currency, 'USD', 'EUR'].map(code =>
    available.find(p => p.currency.toUpperCase() === code)
  ).find(Boolean) ?? available[0]
  if (!price) return ''

  const money = new Intl.NumberFormat('en-IN', {
    style: 'currency', currency: price.currency, trailingZeroDisplay: 'stripIfInteger'
  })
  const scale = 10 ** money.resolvedOptions().maximumFractionDigits
  const amount = value => (price.converted ? '≈' : '') + money.format(value / scale)
  const old = amount(price.oldValue)
  if (!(price.newValue >= 0 && price.newValue < price.oldValue) || price.newValue == null)
    return 'Regular price ' + old
  return '~' + old + '~ → ' + (price.newValue === 0 ? 'FREE' : amount(price.newValue))
}

export function makeFormatter({ channels, stores: allowed, currency, language, timeZone, template }) {
  if (!Array.isArray(channels) || !channels.length || channels.some(c => !Object.hasOwn(offers, c)))
    throw Error('Set channels to a non-empty list of supported FreeStuff channels.')
  if (!Array.isArray(allowed) || allowed.some(s => !/^[a-z0-9_-]+$/.test(s)))
    throw Error('Set stores to an array of lowercase store IDs.')
  if (!/^[A-Z]{3}$/.test(currency) || !/^[a-z]{2,3}$/i.test(language) || !timeZone)
    throw Error('Check currency, language and timeZone in config.json.')
  if (!template?.includes('{title}') || /\{(?!(title|store|offer|description|price|notice|expiry|link)\})/.test(template))
    throw Error('Check the template placeholders. Include {title}.')
  const date = new Intl.DateTimeFormat('en-IN', {
    timeZone, day: 'numeric', month: 'short', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
  })

  return product => {
    if (!product?.title || !channels.includes(product.type) || (product.flags & 16)) return
    if (allowed.length && !allowed.includes(product.store)) return
    const link = (product.urls ?? []).filter(item =>
      /^https?:\/\//i.test(item.url) && URL.canParse(item.url)
    ).sort(byPriority)[0]?.url
    const description = (product.description ?? []).filter(item =>
      item.lang?.split('-')[0].toLowerCase() === language.toLowerCase()
    ).sort(byPriority)[0]?.text
    const fields = {
      title: product.title, store: stores.get(product.store) ?? product.store,
      offer: offers[product.type], price: formatPrice(product.prices ?? [], currency),
      description, notice: product.notice, link,
      expiry: product.until > 0 && !(product.flags & 4) ? 'Ends ' + date.format(product.until) : ''
    }
    return template.replace(/\{(\w+)\}/g, (_, key) => fields[key] ?? '')
      .split('\n').filter(line => line.trim()).join('\n')
  }
}
