import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import answers from '@/lib/sanity/sample-answers.json'
import { contentPageSchema, infoPageSchema, type PageModule } from '@/lib/sanity/schemas'

import { MERCH_HEADING, membershipFeatureContent, moduleButton, upSellRowContent } from './content'

// Brief W116 (WQ373, WQ391, WQ393): what an editor sets on the home page's three new modules, from Sanity's own answer
// (briefs/W116-logs/tools/gen-page-samples.mjs, in the staff app repo), and how the page draws them. What their cards,
// products and hours are is each one's own test (lib/memberships/feature.test.ts, lib/shop/row.test.ts,
// lib/contact/address.test.ts, lib/map/map.test.ts); how they look and move is their stories.

const WEB = path.resolve(__dirname, '../..')
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8')

const modules = contentPageSchema.parse(answers.contentPage).modules
const byKey = <Type extends PageModule['type']>(key: string, type: Type): Extract<PageModule, { type: Type }> => {
  const found = modules.find((module) => module.key === key)
  if (found?.type !== type) throw new Error(`The sample has no ${type} with the key ${key}.`)
  return found as Extract<PageModule, { type: Type }>
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SANITY_PROJECT_ID', 'project')
  vi.stubEnv('NEXT_PUBLIC_SANITY_DATASET', 'production')
})
afterEach(() => vi.unstubAllEnvs())

describe('MembershipFeature: what an editor sets', () => {
  it('its heading, its section settings and its background, cut as a HeroMedia is: 16 by 9 and, for phones, 9 by 16', () => {
    const content = membershipFeatureContent(byKey('mf1', 'membershipFeature'))!
    expect(content).toMatchObject({ heading: 'Join the herd', theme: 'dark', sectionId: 'join' })
    expect(content.background.picture?.alt).toBe('Picture tall')
    const shape = (src: string | undefined) => {
      const query = new URL(src!).searchParams
      return Math.round((Number(query.get('w')) / Number(query.get('h'))) * 100) / 100
    }
    expect([shape(content.background.picture?.desktop.src), shape(content.background.picture?.mobile.src)]).toEqual([1.78, 0.56])
  })

  it('with no background there is nothing for the cards to stand on, and no module', () => {
    expect(byKey('mf2', 'membershipFeature')).toMatchObject({ heading: null, background: null, theme: null, sectionId: null })
    expect(membershipFeatureContent(byKey('mf2', 'membershipFeature'))).toBeNull()
  })

  it('nothing about its cards is in the module: no name, no price, no line', () => {
    expect(Object.keys(byKey('mf1', 'membershipFeature')).sort()).toEqual(['background', 'heading', 'key', 'sectionId', 'theme', 'type'])
  })
})

describe('UpSellRow as a page module: what an editor sets', () => {
  it("its heading, its button and its picks in the editor's order: one that is only a draft, or gone, is not among them", () => {
    expect(upSellRowContent(byKey('us1', 'upSellRow'))).toEqual({ heading: 'Our Merch', button: { text: 'Shop all', href: '/shop' }, productIds: ['product-row-tee', 'product-row-cap'], theme: 'mud', sectionId: 'merch' })
  })

  it("left alone it is Figma's heading with no button and no picks, which is the newest products", () => {
    expect(upSellRowContent(byKey('us2', 'upSellRow'))).toEqual({ heading: MERCH_HEADING, button: null, productIds: [], theme: null, sectionId: null })
    expect(MERCH_HEADING).toBe('Our Merch')
  })
})

describe('Address: what an editor sets', () => {
  it('only a heading and the section settings: its words are Site settings', () => {
    expect(byKey('ad1', 'address')).toEqual({ type: 'address', key: 'ad1', heading: 'Find us', theme: 'dark', sectionId: 'find-us' })
    expect(byKey('ad2', 'address')).toEqual({ type: 'address', key: 'ad2', heading: null, theme: null, sectionId: null })
  })
})

describe('how a page draws them', () => {
  const page = read('components/modules/PageModules.tsx')

  it('each is read where it is drawn: the cards, the products and Site settings are never part of a page\'s own read', () => {
    expect(page).toContain('return <MembershipFeatureModule key={one.key} {...one.content} />')
    expect(page).toContain('return <UpSellRowModule key={one.key} {...one.content} />')
    expect(page).toContain('return <AddressModule key={one.key} heading={one.heading} {...one.section} />')
    expect(read('components/modules/MembershipFeatureModule.tsx')).toContain('await Promise.all([readMembershipFeatureCards(), readMembershipsAddress()])')
    expect(read('components/modules/UpSellRowModule.tsx')).toContain('const cards = await readMerchRow(productIds)')
    expect(read('components/modules/AddressModule.tsx')).toContain('addressDetails(await readSiteSettings())')
  })

  it("the merch row is products only, the newest first: the shop's own cards with no gift card among them", () => {
    const pages = read('lib/shop/pages.ts')
    expect(pages).toContain("return merchRowCards({ items: shopItems({ products, giftCard: null, shop, today: londonToday() }), picked })")
  })

  it('a module with no cards, or no products, draws nothing at all', () => {
    expect(read('components/modules/content/MembershipFeature.tsx')).toContain('if (cards.length === 0) return null')
    expect(read('components/modules/shop/UpSellRow.tsx')).toContain('if (props.cards.length === 0) return null')
  })
})

describe("WQ373: an info page's button", () => {
  it('is read with the page, and is a button only with words and somewhere to go', () => {
    const page = infoPageSchema.parse(answers.infoPage)
    expect(page.button).toMatchObject({ text: 'Change cookie settings', link: { destination: 'cookieSettings' } })
    // It opens the cookie settings (components/ui/SiteLink.tsx).
    expect(moduleButton(page.button)).toEqual({ text: 'Change cookie settings', href: '#cookie-settings' })
    expect(moduleButton(null)).toBeNull()
  })

  it('is drawn under the intro and above the text and the sections, filled, on an info page only: never in a waiver or a popup', () => {
    const parts = read('components/info/InfoParts.tsx')
    expect(parts).toContain("const button = outline === 'page' ? moduleButton(page.button ?? null) : null")
    expect(parts).toContain('<ModuleButtonLink button={button} subject={null} kind="primary" />')
    const [intro, button, body, sections] = ['data-info-part="intro"', 'data-info-part="button"', 'data-info-part="body"', 'data-info-part="sections"'].map((part) => parts.indexOf(part))
    expect(intro).toBeGreaterThan(0)
    expect(button).toBeGreaterThan(intro!)
    expect(body).toBeGreaterThan(button!)
    expect(sections).toBeGreaterThan(body!)
    for (const file of ['app/waiver/page.tsx', 'app/checkout/page.tsx']) expect(read(file), file).toContain('outline="part"')
  })
})
