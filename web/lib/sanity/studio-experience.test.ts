import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { WEBHOOK_FIELDS } from '../../scripts/check-fast-level.mjs'

// Brief W98 in the Studio: The Experience page's modules (WQ291-WQ293) and TextBlock's list (WQ294).

const STUDIO = path.resolve(__dirname, '../../../studio')
const studioFile = (file: string) => readFileSync(path.join(STUDIO, file), 'utf8')

const MODULES = ['facilities', 'addOnFeature', 'backgroundScroll']

/** A type's fields, in order, with what each is. */
const fieldsOf = (source: string) => [...source.matchAll(/defineField\(\{\s*name: '(\w+)',\s*title: '[^']+',\s*type: '(\w+)'/g)].map((match) => [match[1], match[2]])

describe("The Experience page's modules in the Studio", () => {
  it('each is registered, offered on a page and a post, and has the section settings, a name and a preview as every module has', () => {
    const index = studioFile('schemaTypes/index.ts')
    const offered = studioFile('schemaTypes/fields/pageModules.ts')
    for (const name of MODULES) {
      const source = studioFile(`schemaTypes/objects/${name}.ts`)
      expect(index, name).toMatch(new RegExp(`\\n  ${name},\\n`))
      expect(offered, name).toContain(`defineArrayMember({ type: '${name}' })`)
      expect(source, name).toContain('fieldsets: [sectionFieldset],')
      expect(source, name).toContain('...sectionFields(')
      expect(source, name).toMatch(/title: '[A-Z][^']+',\s+type: 'object',\s+icon: [A-Za-z]+Icon,/)
      expect(source, name).toMatch(/preview: \{\s+select: \{/)
      // WQ43: a picture or a video is always the one media block.
      expect(source, name).not.toMatch(/type: '(image|file|picture)'/)
    }
    expect(index).toMatch(/\n {2}facilityRow,\n/)
  })

  it('Facilities: rows of a title, text and their own media, at least one', () => {
    const source = studioFile('schemaTypes/objects/facilities.ts')
    expect(fieldsOf(source)).toEqual([
      ['title', 'string'],
      ['text', 'leadText'],
      ['media', 'media'],
      ['rows', 'array'],
    ])
    expect(source).toMatch(/name: 'rows',[\s\S]*?of: \[defineArrayMember\(\{ type: 'facilityRow' \}\)\],\s+validation: \(rule\) => rule\.min\(1\),/)
    // W108 (WQ335): the shape the editor is told is the shape it is shown in.
    expect(source).toContain("name: 'media', title: 'Image or Video', type: 'media', description: 'Shown 3 by 2 (landscape) on every screen'")
  })

  it('AddOnFeature: the editor picks Add-ons, each once, at least one; the label and the word after each name are typed', () => {
    const source = studioFile('schemaTypes/objects/addOnFeature.ts')
    expect(fieldsOf(source)).toEqual([
      ['heading', 'string'],
      ['addons', 'array'],
      ['suffix', 'string'],
    ])
    expect(source).toMatch(/of: \[defineArrayMember\(\{ type: 'reference', to: \[\{ type: 'addon' \}\] \}\)\],\s+validation: \(rule\) => rule\.min\(1\)\.unique\(\),/)
  })

  it('BackgroundScroll: a background, its line and any number of pictures or videos', () => {
    const source = studioFile('schemaTypes/objects/backgroundScroll.ts')
    expect(fieldsOf(source)).toEqual([
      ['background', 'media'],
      ['line', 'string'],
      ['pictures', 'array'],
    ])
    expect(source).toContain("of: [defineArrayMember({ type: 'media' })],")
    // W108 (WQ336): where the line is, and what the pictures do.
    expect(source).toContain("'A few words in small capitals, kept in the middle of the screen over the pictures'")
    expect(source).toContain("'They float up between the background and the Line, at either side in turn. Shown 4 by 5'")
  })

  it('TextBlock has an optional list of lines', () => {
    expect(studioFile('schemaTypes/objects/textBlock.ts')).toMatch(/name: 'list',\s+title: 'List',\s+type: 'array',\s+description: '[^']+',\s+of: \[defineArrayMember\(\{ type: 'string' \}\)\],\s+\}\),/)
  })

  it('every hint is one short line', () => {
    for (const file of MODULES) {
      const hints = [...studioFile(`schemaTypes/objects/${file}.ts`).matchAll(/description:\s+(?:'((?:[^'\\]|\\.)*)'|"([^"]*)")/g)].map((match) => match[1] ?? match[2] ?? '')
      expect(hints.length, file).toBeGreaterThan(0)
      for (const hint of hints) expect(hint.length, hint).toBeLessThanOrEqual(90)
    }
  })

  it("webhook safety: the Worker's Sanity webhook reads none of them, and an Add-on as it did", () => {
    for (const name of [...MODULES, 'facilityRow']) expect(Object.keys(WEBHOOK_FIELDS), name).not.toContain(name)
    expect(studioFile('schemaTypes/addon.ts')).not.toContain('suffix')
  })
})
