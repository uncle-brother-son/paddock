import { ModuleButtonLink } from '@/components/modules/content/ModuleParts'
import { RichText } from '@/components/ui/RichText'
import { Accordion } from '@/components/ui/navigation/Accordion'
import { hasWords, lastUpdatedLine, numberedBlocks, numberedSections } from '@/lib/info/view'
import { moduleButton } from '@/lib/modules/content'
import type { InfoPage } from '@/lib/sanity/schemas'

import { SectionText } from './SectionText'

/** The parts of an info page this draws: everything under its title. */
export type InfoPartsOf = Pick<InfoPage, 'subHeading' | 'lastUpdated' | 'intro' | 'body' | 'sections' | 'closing'> & { button?: InfoPage['button'] }

type InfoPartsProps = {
  page: InfoPartsOf
  /**
   * Where its headings come in the page's outline. `page`: under the page's own title (an info page): the sub-heading
   * is a line of text, the sections are h2. `part`: one part of a page or a popup with a title of its own (the waiver,
   * the checkout's popup): the sub-heading is this part's heading, an h2, and the sections are h3.
   */
  outline: 'page' | 'part'
  /** An id for the sub-heading, for whatever this part is named by. */
  nameId?: string
}

/**
 * W90c2 (WQ156, WQ157): an info page's parts as Figma draws them (Health & Safety 2031:46598, Terms & Conditions
 * 1287:38182, Privacy 1291:38736, Lost & Found 1291:39170), 32px apart, each drawn only when Sanity holds it:
 * - the sub-heading in Copy 16 and, 16px under it, "Last updated: 20 October 2026" in Copy 14, muted;
 * - the intro in Copy 14;
 * - W116 (WQ373): the page's button, Figma's filled Button (Type=primary, Big=No), as wide as its words. On an info
 *   page only: a waiver or a checkout popup made of these parts never shows it, where it would lead a guest away;
 * - the page's plain text (Lost & Found: headings with no number over their paragraphs and bullets);
 * - the sections as cards that open and close, 8px apart, numbered in their order ("1. Health & Medical
 *   Conditions"), with their sub-headings numbered inside them ("1.1 Making a Booking");
 * - the closing text in Copy 14 (Terms & Conditions; the waiver's closing line), its paragraphs 32px apart.
 *
 * The same parts are a guest's waiver page's middle (989:5376: 1303:43617) and the checkout popup's (1292:41922): the
 * Health & Safety page is the waiver (WQ156). Drawn on the server: every section's words are in the page's HTML,
 * open or not.
 *
 * WQ163 (1 Dec): every section starts shut, everywhere (Figma draws the first open on the info pages and in the
 * checkout's popup; Wayne asked for none open).
 */
export function InfoParts({ page, outline, nameId }: InfoPartsProps) {
  const updated = lastUpdatedLine(page.lastUpdated)
  const sections = numberedSections(page.sections)
  const Name = outline === 'page' ? 'p' : 'h2'
  const sectionLevel = outline === 'page' ? 2 : 3
  const button = outline === 'page' ? moduleButton(page.button ?? null) : null
  return (
    <div data-info-parts="" className="flex flex-col gap-32 text-text-primary">
      {page.subHeading || updated ? (
        <div data-info-part="sub-header" className="flex flex-col gap-16">
          {page.subHeading ? (
            <Name {...(nameId ? { id: nameId } : {})} className="text-copy-16">
              {page.subHeading}
            </Name>
          ) : null}
          {updated ? <p className="text-copy-14 text-text-muted-primary">{updated}</p> : null}
        </div>
      ) : null}
      {hasWords(page.intro) ? (
        <div data-info-part="intro">
          <RichText blocks={page.intro} />
        </div>
      ) : null}
      {button ? (
        <div data-info-part="button" className="flex">
          <ModuleButtonLink button={button} subject={null} kind="primary" />
        </div>
      ) : null}
      {hasWords(page.body) ? (
        <div data-info-part="body">
          <SectionText blocks={numberedBlocks(page.body, null)} headingLevel={sectionLevel} layout="page" />
        </div>
      ) : null}
      {sections.length > 0 ? (
        <div data-info-part="sections" className="flex flex-col gap-8">
          {sections.map((section) => (
            <Accordion key={section.key} label={section.label} spacing="section" headingLevel={sectionLevel}>
              <SectionText blocks={section.blocks} headingLevel={sectionLevel === 2 ? 3 : 4} layout="card" />
            </Accordion>
          ))}
        </div>
      ) : null}
      {hasWords(page.closing) ? (
        <div data-info-part="closing">
          <RichText blocks={page.closing} spacing="panel" />
        </div>
      ) : null}
    </div>
  )
}
