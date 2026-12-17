import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { frameContent } from '@/lib/frame/content'
import { SECTION_THEMES } from '@/lib/modules/section'
import { reads } from '@/lib/sanity/read'
import answers from '@/lib/sanity/sample-answers.json'
import { navigationSchema, siteSettingsSchema } from '@/lib/sanity/schemas'

// Brief W111, item 9 (Wayne, 17 Dec): "Cookie banner colour" in Site Settings: the four themes a module's section can
// have, Fjord unless an editor picks another. How each looks, and that its words and switches can be read, is the
// Frame / Cookie banner stories'.

const WEB = path.resolve(__dirname, '../..')
const read = (file: string) => readFileSync(path.join(WEB, file), 'utf8')

const { parse, evaluate } = createRequire(path.join(WEB, '../studio/package.json'))('groq-js') as {
  parse: (query: string) => unknown
  evaluate: (tree: unknown, options: { dataset: unknown[] }) => Promise<{ get: () => Promise<{ cookieBannerColour: unknown }> }>
}
/** What the site's own query answers for a Site Settings document that holds this. */
const asked = async (held: Record<string, unknown>) =>
  (await (await evaluate(parse(reads.siteSettings.query), { dataset: [{ _id: 'siteSettings', _type: 'siteSettings', siteName: 'The Paddock', ...held }] })).get()).cookieBannerColour

describe('Cookie banner colour, read from Site settings (W111, item 9)', () => {
  const navigation = navigationSchema.parse(answers.navigation)
  const settings = siteSettingsSchema.parse(answers.siteSettings)

  it.each([...SECTION_THEMES])('%s, when an editor chose it', async (theme) => {
    expect(await asked({ cookieBannerColour: theme })).toBe(theme)
    expect(siteSettingsSchema.parse({ ...answers.siteSettings, cookieBannerColour: theme }).cookieBannerColour).toBe(theme)
    expect(frameContent({ ...settings, cookieBannerColour: theme }, navigation, '2026').cookieBannerTheme).toBe(theme)
  })

  it.each([['nothing chosen', {}], ['emptied', { cookieBannerColour: null }], ['a colour there is no such theme of', { cookieBannerColour: 'lilac' }], ['not words at all', { cookieBannerColour: 4 }]])('Fjord for %s', async (_, held) => {
    expect(await asked(held)).toBe('fjord')
  })

  it('Fjord when Site settings is not there or could not be read', () => {
    expect(frameContent(null, navigation, '2026').cookieBannerTheme).toBe('fjord')
  })

  it('the frame gives it to the banner, which puts it on the whole panel, both views', () => {
    expect(read('components/frame/FrameShell.tsx')).toContain('<CookieBanner privacyHref={content.legalPages.privacy} theme={content.cookieBannerTheme} />')
    const banner = read('components/frame/CookieBanner.tsx')
    expect(banner.match(/data-theme=/g)).toHaveLength(1)
    expect(banner).toContain('data-theme={theme}')
  })
})

describe('in the Studio', () => {
  it("a choice in the Site group, of the modules' own list of themes, Fjord at first, said in plain words", () => {
    const source = read('../studio/schemaTypes/siteSettings.ts')
    const field = /defineField\(\{\s*name: 'cookieBannerColour',[\s\S]*?\n {4}\}\),/.exec(source)?.[0] ?? ''
    expect(field).toContain("title: 'Cookie banner colour',")
    expect(field).toContain("type: 'string',")
    expect(field).toContain("group: 'site',")
    expect(field).toContain("description: 'The colour of the cookie banner at the bottom of the page. Fjord unless you choose another.',")
    expect(field).toContain("options: { list: SECTION_THEMES, layout: 'radio', direction: 'horizontal' },")
    expect(field).toContain("initialValue: 'fjord',")
    expect(source).toContain("import { SECTION_THEMES } from './fields/sectionSettings'")
    // The one list: the modules' Theme field offers it too.
    const modules = read('../studio/schemaTypes/fields/sectionSettings.ts')
    expect(modules).toContain('export const SECTION_THEMES = [')
    expect(modules).toContain("options: { list: SECTION_THEMES, layout: 'radio', direction: 'horizontal' },")
  })
})
