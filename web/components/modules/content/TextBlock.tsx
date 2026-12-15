import { useId } from 'react'

import { Grid } from '@/components/layout/Grid'
import type { TextBlockContent } from '@/lib/modules/content'

import { LeadText, ModuleButtonLink } from './ModuleParts'
import { ModuleSection } from './ModuleSection'

/**
 * Where the words stand in the grid. From 768px they are 12 of its 24 columns: from the second (left), from the
 * twelfth (right), or the middle twelve (center). Below, 5 of its 6: the first five (left), the last five (right),
 * or all six (center).
 */
const PLACE = {
  left: 'col-span-5 col-start-1 items-start md:col-span-12 md:col-start-2',
  right: 'col-span-5 col-start-2 items-start md:col-span-12 md:col-start-12',
  center: 'col-span-full items-center text-center md:col-span-12 md:col-start-7',
} as const

/**
 * TextBlock (W80; Figma "TextBlock", 1627:11922): a heading in Label 12, text in H2 and a button (Button,
 * Type=secondary, or Type=primary when the editor chose the dark one: W95), 40px apart, with 120px above and below (80px below 768px). Orientation=left, right or center:
 * left and right are both set from the left, at the left or the right of the page; center is centred. Each of the
 * three parts can be left out (Figma's Show Header, Show Copy, Show Button).
 *
 * W98 (WQ294; Figma's The Experience, 1360:43883): with a `list` the words are at the left whatever the Orientation, on
 * 14 of the 24 columns and 8px in, in H1 with 16px between paragraphs, the button 80px under them; and the list is at the
 * right, on the last seven columns, in Copy 14 with bullets. Below 768px, where Figma draws none, the list is under the
 * words. A block with no list is exactly what it was.
 */
export function TextBlock({ heading, text, button, align, buttonStyle = 'secondary', list, theme, sectionId }: TextBlockContent) {
  const headingId = useId()
  const label = heading ? (
    <h2 id={headingId} className="text-label-12 text-text-primary">
      {heading}
    </h2>
  ) : null
  return (
    <ModuleSection module="text-block" theme={theme} sectionId={sectionId} data-orientation={list ? 'left' : align} {...(heading ? { 'aria-labelledby': headingId } : {})} className="py-80 md:py-120">
      <Grid className={list ? 'items-start gap-y-80' : ''}>
        {list ? (
          <>
            {label || text.length > 0 || button ? (
              <div data-text-block="copy" className="col-span-full flex flex-col items-start gap-80 md:col-span-14 md:pl-8">
                {label || text.length > 0 ? (
                  <div className="flex flex-col gap-40">
                    {label}
                    <LeadText paragraphs={text} size="h1" apart />
                  </div>
                ) : null}
                {button ? <ModuleButtonLink button={button} kind={buttonStyle} /> : null}
              </div>
            ) : null}
            {/* One text, trimmed as a whole, with 4px between its lines, as Figma sets it. */}
            <ul data-text-block="list" className="col-span-full list-disc pl-20 text-copy-14 text-text-primary md:col-span-7 md:col-start-18 [&>li+li]:mt-4">
              {list.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          </>
        ) : (
          <div data-text-block="copy" className={`flex flex-col gap-40 ${PLACE[align]}`}>
            {label}
            <LeadText paragraphs={text} />
            {button ? <ModuleButtonLink button={button} kind={buttonStyle} /> : null}
          </div>
        )}
      </Grid>
    </ModuleSection>
  )
}
