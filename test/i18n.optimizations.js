import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { I18n } from '#i18n'
import * as cardinals from '#lib/cardinals'

describe('translation optimization regressions', () => {
  it('only reads enumerable helper aliases when configuring the API', () => {
    const api = Object.create({ __n: 'inherited' })
    Object.defineProperty(api, '__h', { value: 'hidden' })
    api.__ = 'translate'
    Object.defineProperty(api, Symbol('metadata'), {
      enumerable: true,
      get() { throw new Error('unrelated metadata') }
    })
    const register = {}
    new I18n({ staticCatalog: { en: { title: 'Hello' } }, api, register })
    assert.equal(register.translate('title'), 'Hello')
    assert.equal(register.__n('title', 2), 'Hello')
    assert.deepEqual(register.__h('title'), [{ en: 'Hello' }])
  })

  it('leaves application helpers alone without reading the corresponding i18n method', () => {
    const i18n = new I18n({ staticCatalog: { en: {} } })
    Object.defineProperty(i18n, '__', {
      get() { throw new Error('unexpected helper lookup') }
    })
    const request = { __: () => 'application' }
    i18n.init(request)
    assert.equal(request.__(), 'application')
  })

  it('reuses helpers on their own scope and rebinds copies on another request', () => {
    const i18n = new I18n({
      staticCatalog: { en: { title: 'Hello' }, lv: { title: 'Sveiki' } },
      api: { __: 't' }
    })
    const first = {}
    i18n.init(first)
    const translate = first.t
    i18n.init(first)
    assert.equal(first.t, translate)

    const second = { ...first, headers: { 'accept-language': 'lv' } }
    i18n.init(second)
    const detached = second.t
    assert.equal(detached('title'), 'Sveiki')
    assert.equal(translate('title'), 'Hello')
  })

  it('warns for implicit locales and follows fallbacks if the default disappears', () => {
    const warnings = []
    const i18n = new I18n({
      staticCatalog: { en: { title: 'Hello' }, lv: { title: 'Sveiki' } },
      fallbacks: { en: 'lv' },
      logWarnFn: (message) => warnings.push(message)
    })
    assert.equal(i18n.__('title'), 'Hello')
    i18n.removeLocale('en')
    assert.equal(i18n.__('title'), 'Sveiki')
    assert.equal(warnings.length, 2)
  })

  it('selects cached interval rules for changing counts and catalog values', () => {
    const catalog = { choice: '[0] none|[1] one|[2,10] a few|[11,] many|fallback' }
    const i18n = new I18n({ staticCatalog: { en: catalog } })
    const cases = [[0, 'none'], [12, 'many'], [1, 'one'], [3, 'a few'],
      [-1, 'fallback'], [NaN, 'fallback'], [Infinity, 'many']]
    for (const [count, expected] of [...cases, ...cases.toReversed()]) {
      assert.equal(i18n.__n('choice', count), expected)
    }
    catalog.choice = '[0,] changed|fallback'
    assert.equal(i18n.__n('choice', 3), 'changed')
    catalog.choice = '[0] none|[1] one|[2,10] a few|[11,] many|fallback'
    assert.equal(i18n.__n('choice', 3), 'a few')
  })

  it('keeps interval fallback ordering through cache eviction and reconfiguration', () => {
    const i18n = new I18n({ staticCatalog: { en: {} } })
    for (let index = 0; index < 1100; index += 1) {
      assert.equal(i18n.__n(`[0] zero|[1,] value ${index}|last fallback`, 2), `value ${index}`)
    }
    assert.equal(i18n.__n('[0] zero|[1,] value 0|last fallback', -1), 'last fallback')
    i18n.configure({ staticCatalog: { en: { choice: '[0] zero|[1,] {{name}}' } } })
    assert.equal(i18n.__n('choice', 2, { name: 'Alice' }), 'Alice')
  })

  it('reads current nested catalog branches after replacement and deletion', () => {
    const catalog = { group: { nested: { value: 'first' } } }
    const i18n = new I18n({ staticCatalog: { en: catalog }, objectNotation: true })
    assert.equal(i18n.__('group.nested.value'), 'first')
    catalog.group = { nested: { value: 'second' } }
    assert.equal(i18n.__('group.nested.value'), 'second')
    delete catalog.group.nested.value
    assert.equal(i18n.__('group.nested.value:default'), 'default')
    catalog.group = 42
    assert.equal(i18n.__('group.nested.value:rebuilt'), 'rebuilt')
  })

  it('allows missing-key callbacks to re-enter the same nested path', () => {
    let calls = 0
    const i18n = new I18n({
      staticCatalog: { en: {} },
      objectNotation: true,
      missingKeyFn(locale, value) {
        calls += 1
        assert.deepEqual(i18n.__('group.value'), {})
        return `${locale}:${value}`
      }
    })
    assert.equal(i18n.__('group.value'), 'en:group.value')
    assert.equal(i18n.__('group.value'), 'en:group.value')
    assert.equal(calls, 1)
  })

  it('keeps named values live and respects bound translation scopes', () => {
    const i18n = new I18n({ staticCatalog: {
      en: { greeting: 'Hello {{name}}' },
      de: { greeting: 'Hallo {{name}}' }
    } })
    const scope = { locale: 'de' }
    const named = { name: 'Alice' }
    assert.equal(i18n.__.call(scope, 'greeting', named), 'Hallo Alice')
    named.name = 'Bob'
    assert.equal(i18n.__('greeting', named), 'Hello Bob')
  })

  it('preserves short plural counts, scopes, and mutable catalogs', () => {
    const catalog = { choice: { one: '%s item', other: '%s items' } }
    const i18n = new I18n({ staticCatalog: { en: catalog, de: {
      choice: { one: '%s Ding', other: '%s Dinge' }
    } }, fallbacks: { xx: 'de' } })
    for (const count of [0, 1, 2, -1, 0.5, NaN, Infinity, -Infinity]) {
      const expected = `${count} ${count === 1 ? 'item' : 'items'}`
      assert.equal(i18n.__n('choice', count), expected)
      assert.equal(i18n.__n('choice', String(count)), expected)
    }
    assert.equal(i18n.__n.call({ scope: { locale: 'de' } }, 'choice', 2), '2 Dinge')
    assert.equal(i18n.__n.call({ locale: 'xx' }, 'choice', '1'), '1 Ding')
    catalog.choice = { one: 'changed', other: 'changed plural' }
    assert.equal(i18n.__n('choice', 2), 'changed plural')
  })

  it('selects plural categories per locale across the small-count cache boundary', () => {
    const forms = { one: 'one', few: 'few', many: 'many', other: 'other' }
    const i18n = new I18n({ staticCatalog: { en: { items: forms }, ru: { items: forms } } })
    const cases = [[62, 'few'], [63, 'few'], [64, 'few'], [65, 'many'], [1.5, 'other']]
    for (const [count, russian] of [...cases, ...cases.toReversed()]) {
      assert.equal(i18n.__n.call({ locale: 'ru' }, 'items', count), russian)
      assert.equal(i18n.__n.call({ locale: 'en' }, 'items', count), 'other')
    }
  })

  it('keeps loaded plural rules independent of later prototype additions', () => {
    const locale = 'lv-test'
    const items = { one: 'one', other: 'other' }
    const i18n = new I18n({ staticCatalog: { [locale]: { items } }, defaultLocale: locale })
    Object.defineProperty(Object.prototype, locale, { configurable: true, value: () => 'other' })
    try {
      assert.equal(i18n.__n('items', 101), 'one')
    } finally {
      delete Object.prototype[locale]
    }
  })

  it('matches cardinal rules across repeated integer endings and exceptional counts', () => {
    const forms = { zero: 'zero', one: 'one', two: 'two', few: 'few', many: 'many', other: 'other' }
    const counts = [
      ...Array.from({ length: 100 }, (_, index) => 10000 + index),
      0, 1, 63, 64, 101, 111, 121, -11, -101, 100.1, 100.11,
      Number.MAX_SAFE_INTEGER, 1e21, 1e22, NaN, Infinity, -Infinity
    ]
    for (const [locale, cardinal] of Object.entries(cardinals)) {
      const i18n = new I18n({ staticCatalog: { [locale]: { items: forms } } })
      i18n.setLocale(locale)
      for (const count of counts) {
        assert.equal(i18n.__n('items', count), cardinal(count), `${locale} ${count}`)
      }
    }
  })

  it('clears cached flat and nested paths when the separator changes', () => {
    const staticCatalog = { en: { 'group/value': 'flat', group: { value: 'nested' } } }
    const i18n = new I18n({ staticCatalog, objectNotation: true })
    assert.equal(i18n.__('group/value'), 'flat')
    assert.equal(i18n.__('group.value'), 'nested')
    i18n.configure({ staticCatalog, objectNotation: '/' })
    assert.equal(i18n.__('group/value'), 'nested')
    assert.equal(i18n.__('group.value'), 'group.value')
  })
})
