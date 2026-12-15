import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { WEBHOOK_FIELDS } from '../../scripts/check-fast-level.mjs'

// Brief W100 in the Studio: the Feature Gallery module (WQ302).

const STUDIO = path.resolve(__dirname, '../../../studio')
const studioFile = (file: string) => readFileSync(path.join(STUDIO, file), 'utf8')
const source = studioFile('schemaTypes/objects/featureGallery.ts')

describe('Feature Gallery in the Studio', () => {
  it('is registered with its card, offered on a page and a post, and has the section settings, a name and a preview', () => {
    const index = studioFile('schemaTypes/index.ts')
    for (const name of ['featuredCard', 'featureGallery']) expect(index, name).toMatch(new RegExp(`\\n  ${name},\\n`))
    expect(studioFile('schemaTypes/fields/pageModules.ts')).toContain("defineArrayMember({ type: 'featureGallery' })")
    expect(source).toContain('fieldsets: [sectionFieldset],')
    expect(source).toContain('...sectionFields(),')
    expect(source).toMatch(/title: 'Feature Gallery',\s+type: 'object',\s+icon: PresentationIcon,/)
    expect(source.match(/preview: \{\s+select: \{/g)).toHaveLength(2)
  })

  it('a card is its media and its name, both asked for, and a link to anywhere; the module a heading, its cards and a button', () => {
    expect([...source.matchAll(/defineField\(\{\s*name: '(\w+)',\s*title: '[^']+',\s*type: '(\w+)'/g)].map((match) => [match[1], match[2]])).toEqual([
      ['media', 'media'],
      ['name', 'string'],
      ['link', 'linkTo'],
      ['heading', 'string'],
      ['cards', 'array'],
      ['button', 'moduleButton'],
    ])
    expect(source.match(/validation: \(rule\) => rule\.required\(\)/g)).toHaveLength(2)
    expect(source).toMatch(/of: \[defineArrayMember\(\{ type: 'featuredCard' \}\)\],\s+validation: \(rule\) => rule\.min\(1\),/)
    // WQ43: a picture or a video is always the one media block.
    expect(source).not.toMatch(/type: '(image|file|picture)'/)
  })

  it('every hint is one short line', () => {
    const hints = [...source.matchAll(/description: '((?:[^'\\]|\\.)*)'/g)].map((match) => match[1]!)
    expect(hints).toHaveLength(6)
    for (const hint of hints) expect(hint.length, hint).toBeLessThanOrEqual(90)
  })

  it("webhook safety: the Worker's Sanity webhook reads neither", () => {
    for (const name of ['featuredCard', 'featureGallery']) expect(Object.keys(WEBHOOK_FIELDS), name).not.toContain(name)
  })
})
