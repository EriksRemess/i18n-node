import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { I18n } from '../index.js'
import * as cardinals from '../lib/cardinals.js'
import { compare } from './benchmark.js'

const implementations = [['local', I18n]]
if (process.env.I18N_BASELINE) {
  const module = await import(pathToFileURL(resolve(process.env.I18N_BASELINE)))
  implementations.unshift(['baseline', module.I18n])
}

const named = { name: 'Alice' }
const dotted = { user: { name: 'Alice', city: 'Riga' } }
const section = {
  items: Array.from({ length: 10 }, (_, value) => ({ name: 'item', value }))
}
const intervals = Array.from({ length: 2048 }, (_, index) =>
  `[0] none ${index}|[1] one ${index}|[2,10] a few ${index}|[11,] many ${index}`
)
const cases = [
  ['flat plain text', (i18n) => i18n.__('plain'), { objectNotation: false }],
  ['flat named values', (i18n) => i18n.__('named', named), { objectNotation: false }],
  ['plain text', (i18n) => i18n.__('plain')],
  ['positional values', (i18n) => i18n.__('positional', 'Alice', 42)],
  ['named values', (i18n) => i18n.__('named', named)],
  ['dotted values', (i18n) => i18n.__('dotted', dotted)],
  ['sections', (i18n) => i18n.__('section', section)],
  ['plurals', (i18n, index) => i18n.__n('plural', 'plurals', index % 5)],
  ['short plurals', (i18n, index) => i18n.__n('plural', index % 5)],
  ['short string counts', (i18n, index) => i18n.__n('plural', String(index % 5))],
  ['named plurals', (i18n, index) => i18n.__n('plural', index % 5, named)],
  ['intervals', (i18n, index) => i18n.__n('interval', index % 15)],
  ['rotating intervals', (i18n, index, catalog) => {
    catalog.interval = intervals[index % 100]
    return i18n.__n('interval', index % 15)
  }],
  ['interval cache misses', (i18n, index, catalog) => {
    catalog.interval = intervals[index % intervals.length]
    return i18n.__n('interval', index % 15)
  }],
  ['nested catalog', (i18n) => i18n.__('group.nested.greeting', named)]
]

for (const [label, run, options] of cases) {
  const variants = implementations.map(([name, Constructor]) => {
    const catalog = {
      plain: 'Hello',
      named: 'Hello {{name}}',
      dotted: '{{user.name}} in {{user.city}}',
      section: '{{#items}}{{name}}={{value}};{{/items}}',
      positional: 'Hello %s (%d)',
      plural: { one: '%s item', other: '%s items' },
      interval: '[0] none|[1] one|[2,10] a few|[11,] many',
      group: { nested: { greeting: 'Hello {{name}}' } }
    }
    const i18n = new Constructor({
      staticCatalog: { en: catalog },
      defaultLocale: 'en',
      objectNotation: true,
      ...options
    })
    i18n.setLocale('en')
    return [name, (index) => run(i18n, index, catalog)]
  })

  for (const index of [0, 1, 5, 20]) {
    const expected = variants[0][1](index)
    for (const [, fn] of variants) {
      assert.equal(fn(index), expected)
    }
  }
  compare(`i18n ${label}`, variants)
}

const implicit = implementations.map(([name, Constructor]) => {
  const i18n = new Constructor({ staticCatalog: { en: { plain: 'Hello' } }, objectNotation: true })
  assert.equal(i18n.__('plain'), 'Hello')
  return [name, () => i18n.__('plain')]
})
compare('i18n plain text, implicit default locale', implicit)

for (const locale of ['en', 'lv', 'uk', 'ru']) {
  const variants = implementations.map(([name, Constructor]) => {
    const items = { zero: '%s zero', one: '%s one', few: '%s few', many: '%s many', other: '%s other' }
    const i18n = new Constructor({ staticCatalog: { [locale]: { items } } })
    i18n.setLocale(locale)
    return [name, (index) => i18n.__n('items', 64 + index % 10000)]
  })
  for (const count of [64, 100, 101, 111, 121, 122, 10063]) {
    const expected = `${count} ${cardinals[locale](count)}`
    for (const [, fn] of variants) assert.equal(fn(count - 64), expected)
  }
  compare(`i18n ${locale} plurals, counts 64–10063`, variants)
}

for (const size of [64, 2048]) {
  const keys = Array.from({ length: size }, (_, index) => `message${index}`)
  const variants = implementations.map(([name, Constructor]) => {
    const catalog = Object.fromEntries(keys.map((key) => [key, `${key} for {{name}} in {{city}}`]))
    const i18n = new Constructor({ staticCatalog: { en: catalog }, objectNotation: true })
    i18n.setLocale('en')
    const view = { name: 'Alice', city: 'Riga' }
    return [name, (index) => i18n.__(keys[index % size], view)]
  })
  for (const [, translate] of variants) {
    assert.equal(translate(size - 1), `${keys[size - 1]} for Alice in Riga`)
  }
  compare(`i18n named values, ${size} rotating keys`, variants)
}

const headers = { 'accept-language': 'lv-LV,lv;q=0.9,en-US;q=0.8,en;q=0.7' }
const fallbackHeaders = { 'accept-language': 'lv-LV,en;q=0.9' }
for (const [label, requestHeaders, fallbacks] of [
  ['no header', {}],
  ['Accept-Language', headers],
  ['literal fallback misses', headers, { de: 'en', fr: 'en', it: 'en', zh: 'ja' }],
  ['literal fallback', fallbackHeaders, { 'lv-LV': 'lv' }],
  ['wildcard fallback', fallbackHeaders, { 'lv-*': 'lv', 'en-*': 'en' }]
]) {
  const variants = implementations.map(([name, Constructor]) => {
    const staticCatalog = { en: { title: 'Hello' }, lv: { title: 'Sveiki' }, uk: {}, ja: {} }
    const i18n = new Constructor({ staticCatalog, fallbacks })
    const run = () => {
      const res = { locals: {} }
      i18n.init({ headers: requestHeaders, res }, res)
      return res.locals.__('title')
    }
    assert.equal(run(), requestHeaders['accept-language'] ? 'Sveiki' : 'Hello')
    return [name, run]
  })
  compare(`i18n init and translate, ${label}`, variants)
}
