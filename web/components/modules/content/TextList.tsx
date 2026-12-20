import { Grid } from '@/components/layout/Grid'
import type { TextListContent } from '@/lib/modules/content'

import { LeadText, ModuleButtonLink } from './ModuleParts'
import { ModuleSection } from './ModuleSection'

/**
 * Where the list and the words stand in the grid. From 768px, side by side on 24 columns, from the third: the words on
 * 12 and the list on the seven from the sixteenth (left), or the list on seven and the words on the 13 after it
 * (right). Below, one under the other on the first five of its 6 columns (left) or the last five (right).
 */
const PLACE = {
  left: { copy: 'col-span-5 col-start-1 md:col-span-12 md:col-start-3', list: 'col-span-5 col-start-1 md:col-span-7 md:col-start-16' },
  right: { copy: 'col-span-5 col-start-2 md:col-span-13 md:col-start-10', list: 'col-span-5 col-start-2 md:col-span-7 md:col-start-3' },
} as const

/**
 * TextList (W119, WQ408; Figma "TextList", 2342:17508): text in Copy 14 with a button (Button, Type=secondary) 40px
 * under it, and a list in H2, 24px between its lines; 120px above and below (80px below 768px). Orientation=left: the
 * words at the left and the list at the right, and on a phone the words first. Orientation=right: the other way round,
 * and on a phone the list first. Orientation=center: the list above the words, all centred, on the middle 12 of the 24
 * columns (all 6 on a phone). One under the other they are 80px apart. The text, the button and the list can each be
 * left out.
 */
export function TextList({ text, button, list, orientation, theme, sectionId }: TextListContent) {
  const centred = orientation === 'center'
  const copy =
    text.length > 0 || button ? (
      <div key="copy" data-text-list="copy" className={`flex flex-col gap-40 ${centred ? 'items-center' : `items-start ${PLACE[orientation].copy}`}`}>
        <LeadText paragraphs={text} size="copy-14" />
        {button ? <ModuleButtonLink button={button} subject={null} /> : null}
      </div>
    ) : null
  const lines =
    list.length > 0 ? (
      // `role`: Safari doesn't read a list with no markers as a list without it.
      <ul key="list" role="list" data-text-list="list" className={`flex flex-col gap-24 text-text-primary ${centred ? '' : PLACE[orientation].list}`}>
        {list.map((line, index) => (
          <li key={index} className="text-h2">
            {line}
          </li>
        ))}
      </ul>
    ) : null
  return (
    <ModuleSection module="text-list" theme={theme} sectionId={sectionId} data-orientation={orientation} className="py-80 md:py-120">
      <Grid className="items-start gap-y-80">
        {centred ? (
          <div className="col-span-full flex flex-col gap-80 text-center md:col-span-12 md:col-start-7">
            {lines}
            {copy}
          </div>
        ) : orientation === 'right' ? (
          [lines, copy]
        ) : (
          [copy, lines]
        )}
      </Grid>
    </ModuleSection>
  )
}
