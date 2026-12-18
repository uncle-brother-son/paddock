import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { WEBHOOK_FIELDS } from '../../scripts/check-fast-level.mjs'

// Brief W116 in the Studio: Membership Feature, Merch Row (UpSellRow) and Address and Map (WQ391, WQ393), and an info
// page's button (WQ373).

const STUDIO = path.resolve(__dirname, '../../../studio')
const studioFile = (file: string) => readFileSync(path.join(STUDIO, file), 'utf8')
const fieldsOf = (source: string) => [...source.matchAll(/defineField\(\{\s*name: '(\w+)',\s*title: '[^']+',\s*type: '(\w+)'/g)].map((match) => [match[1], match[2]])

const MODULES = [
  { file: 'membershipFeature', type: 'membershipFeature', exported: 'membershipFeature', title: 'Membership Feature' },
  { file: 'upSellRow', type: 'upSellRow', exported: 'upSellRow', title: 'Merch Row' },
  { file: 'address', type: 'address', exported: 'addressModule', title: 'Address and Map' },
]

describe('the home page modules in the Studio', () => {
  it.each(MODULES)('$title is registered, offered on a page and a post, and has the section settings, a name and a preview', ({ file, type, exported, title }) => {
    const source = studioFile(`schemaTypes/objects/${file}.ts`)
    expect(studioFile('schemaTypes/index.ts')).toMatch(new RegExp(`\\n  ${exported},\\n`))
    expect(studioFile('schemaTypes/fields/pageModules.ts')).toContain(`defineArrayMember({ type: '${type}' })`)
    expect(source).toMatch(new RegExp(`name: '${type}',\\s+title: '${title}',\\s+type: 'object',`))
    expect(source).toContain('fieldsets: [sectionFieldset],')
    expect(source).toContain('...sectionFields(),')
    expect(source).toMatch(/preview: \{\s+select: \{/)
  })

  it('Membership Feature is a heading and a background, which is asked for: nothing about a card is typed here', () => {
    const source = studioFile('schemaTypes/objects/membershipFeature.ts')
    expect(fieldsOf(source)).toEqual([['heading', 'string'], ['background', 'media']])
    expect(source.match(/validation: \(rule\) => rule\.required\(\)/g)).toHaveLength(1)
    // WQ43: a picture or a video is always the one media block, which holds the picture's alt text.
    expect(source).not.toMatch(/type: '(image|file|picture|number)'/)
  })

  it('Merch Row is a heading, a button and products to pick, each once; nothing is asked for', () => {
    const source = studioFile('schemaTypes/objects/upSellRow.ts')
    expect(fieldsOf(source)).toEqual([['heading', 'string'], ['button', 'moduleButton'], ['products', 'array']])
    expect(source).toContain("of: [defineArrayMember({ type: 'reference', to: [{ type: 'product' }], weak: true })],")
    expect(source).toContain('validation: (rule) => rule.unique(),')
    expect(source).not.toContain('rule.required()')
  })

  it("Address and Map is only a heading: the hours and the address are Site Settings' own", () => {
    const source = studioFile('schemaTypes/objects/address.ts')
    expect(fieldsOf(source)).toEqual([['heading', 'string']])
    expect(source).not.toContain('rule.required()')
    const settings = studioFile('schemaTypes/siteSettings.ts')
    for (const field of ["name: 'address',", "name: 'openingHours',"]) expect(settings).toContain(field)
  })

  it('no rule is written as a list (a deployed schema would lose its options)', () => {
    for (const { file } of MODULES) expect(studioFile(`schemaTypes/objects/${file}.ts`), file).not.toMatch(/validation: \(rule\) => \[/)
  })

  it("webhook safety: the Worker's Sanity webhook reads none of them, nor an info page", () => {
    for (const name of ['membershipFeature', 'upSellRow', 'address', 'infoPage']) expect(Object.keys(WEBHOOK_FIELDS), name).not.toContain(name)
  })
})

describe("an info page's button in the Studio (WQ373)", () => {
  it('is the module button, optional, between the intro and the text', () => {
    const page = studioFile('schemaTypes/infoPage.ts')
    expect(page).toMatch(/name: 'button',\s+title: 'Button',\s+type: 'moduleButton',\s+description: '[^']+',\s+\}\),\s+defineField\(\{\s+name: 'body',/)
    expect(page.indexOf("name: 'intro',")).toBeLessThan(page.indexOf("name: 'button',"))
    // A button can go to the cookie settings.
    expect(studioFile('schemaTypes/objects/linkTo.ts')).toContain('cookieSettings')
  })
})
