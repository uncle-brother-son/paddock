import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { expect } from 'storybook/test'

import { painted } from '@/components/ui/story-kit'

import { MORE_THAN_A_SAUNA } from './sample-experience'
import { box, DESKTOP, fontsIn, inDark, MOBILE, near, SAMPLE_BUTTON, SAMPLE_PARAGRAPHS, SAMPLE_TEXT } from './story-parts'
import { TextList } from './TextList'

// Figma "TextList" (05 Modules > Content, 2342:17508): a story for each of Figma's six variants, under Figma's name
// for it, in Light and in Dark, and each again without its button.

/** Figma's own five lines. */
const LIST = ['Changing facilities', 'Showers and toilets', 'Towel and robe hire', 'Freshly prepared refreshments', 'On-site parking']

const meta = {
  title: 'Modules/Content/TextList',
  component: TextList,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { text: SAMPLE_TEXT, button: SAMPLE_BUTTON, list: LIST, orientation: 'left', theme: null, sectionId: null },
} satisfies Meta<typeof TextList>

export default meta
type Story = StoryObj<typeof meta>

const parts = (canvasElement: HTMLElement) => {
  const section = canvasElement.querySelector('[data-module="text-list"]') as HTMLElement
  return {
    section,
    copy: section.querySelector('[data-text-list="copy"]') as HTMLElement,
    text: section.querySelector('[data-module-text]') as HTMLElement,
    button: section.querySelector('a') as HTMLElement,
    list: section.querySelector('[data-text-list="list"]') as HTMLElement,
  }
}

type Place = [left: number, width: number]
type Variant = {
  orientation: 'left' | 'right' | 'center'
  copy: Place
  list: Place
  padding: number
  /** The whole section, as Figma has it. */
  height: number
  /** One under the other, 80px apart, with this one first; or side by side, level at their tops. */
  first: 'copy' | 'list' | 'level'
}

/** One variant: the words and the list at their columns, the text in Copy 14, the button 40px under it, the list in H2 with 24px between its lines. */
const variant = (globals: typeof DESKTOP, { orientation, copy: copyAt, list: listAt, padding, height, first }: Variant): Story => ({
  globals,
  args: { orientation },
  play: async ({ canvas, canvasElement }) => {
    const { section, copy, text, button, list } = parts(canvasElement)
    const lines = canvas.getAllByRole('listitem')
    await fontsIn(text, lines[0]!)
    await expect([near(box(copy).left), near(box(copy).width)]).toEqual(copyAt)
    await expect([near(box(list).left), near(box(list).width)]).toEqual(listAt)

    const top = Math.min(box(copy).top, box(list).top)
    const bottom = Math.max(box(copy).bottom, box(list).bottom)
    await expect([near(top - box(section).top), near(box(section).bottom - bottom)]).toEqual([padding, padding])
    if (first === 'level') await expect(near(box(copy).top)).toBe(near(box(list).top))
    else await expect(near(first === 'copy' ? box(list).top - box(copy).bottom : box(copy).top - box(list).bottom)).toBe(80)
    // A browser and Figma round a line's capitals differently, by less than a pixel a line.
    await expect(Math.abs(box(section).height - height)).toBeLessThan(3)

    await expect(near(box(button).top - box(text).bottom)).toBe(40)
    for (const [index, line] of lines.slice(1).entries()) await expect(near(box(line).top - box(lines[index]!).bottom)).toBe(24)
    await expect(lines.map((line) => line.textContent)).toEqual(LIST)
    await expect([getComputedStyle(text).fontSize, getComputedStyle(lines[0]!).fontSize]).toEqual(['14px', globals === DESKTOP ? '24px' : '22px'])
    const ink = painted(section, 'text-text-primary', 'color')
    await expect([getComputedStyle(text).color, getComputedStyle(lines[0]!).color, getComputedStyle(button).backgroundColor]).toEqual([ink, ink, painted(section, 'bg-surface-card')])

    const centred = orientation === 'center'
    await expect([getComputedStyle(text).textAlign, getComputedStyle(lines[0]!).textAlign]).toEqual(centred ? ['center', 'center'] : ['start', 'start'])
    const middle = (element: Element) => box(element).left + box(element).width / 2
    if (centred) await expect(Math.abs(middle(button) - middle(copy))).toBeLessThan(1)
    else await expect(near(box(button).left)).toBe(copyAt[0])
    // Read in the order it is drawn.
    const copyIsFirst = Boolean(copy.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING)
    await expect(copyIsFirst).toBe(orientation === 'left')
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

/** The same variant with no button: the words end with the text. */
const noButton = (globals: typeof DESKTOP, orientation: 'left' | 'right' | 'center'): Story => ({
  globals,
  args: { orientation, button: null },
  play: async ({ canvas, canvasElement }) => {
    const { copy, text, list } = parts(canvasElement)
    await fontsIn(text, canvas.getAllByRole('listitem')[0]!)
    await expect(canvas.queryByRole('link')).toBeNull()
    await expect(near(box(copy).bottom)).toBe(near(box(text).bottom))
    // One under the other they are still 80px apart.
    if (globals === MOBILE || orientation === 'center') {
      await expect(near(orientation === 'left' ? box(list).top - box(copy).bottom : box(copy).top - box(list).bottom)).toBe(80)
    }
  },
})

/** Device=desktop, Orientation=left (2342:17509): the words on 12 columns from the third, the list on seven from the sixteenth. */
export const DesktopLeft: Story = { ...variant(DESKTOP, { orientation: 'left', copy: [134, 700], list: [901, 405], padding: 120, height: 421, first: 'level' }), name: 'Device=desktop, Orientation=left' }
export const DesktopLeftDark: Story = { ...inDark(DesktopLeft), name: 'Device=desktop, Orientation=left (Dark)' }
export const DesktopLeftNoButton: Story = { ...noButton(DESKTOP, 'left'), name: 'Device=desktop, Orientation=left, Show Button=no' }

/** Device=mobile, Orientation=left (2342:17526): the grid's first five columns, the words first. */
export const MobileLeft: Story = { ...variant(MOBILE, { orientation: 'left', copy: [16, 297], list: [16, 297], padding: 80, height: 574, first: 'copy' }), name: 'Device=mobile, Orientation=left' }
export const MobileLeftDark: Story = { ...inDark(MobileLeft), name: 'Device=mobile, Orientation=left (Dark)' }
export const MobileLeftNoButton: Story = { ...noButton(MOBILE, 'left'), name: 'Device=mobile, Orientation=left, Show Button=no' }

/** Device=desktop, Orientation=right (2342:17532): the list on seven columns from the third, the words on the 13 after it. */
export const DesktopRight: Story = { ...variant(DESKTOP, { orientation: 'right', copy: [547, 759], list: [134, 405], padding: 120, height: 421, first: 'level' }), name: 'Device=desktop, Orientation=right' }
export const DesktopRightDark: Story = { ...inDark(DesktopRight), name: 'Device=desktop, Orientation=right (Dark)' }
export const DesktopRightNoButton: Story = { ...noButton(DESKTOP, 'right'), name: 'Device=desktop, Orientation=right, Show Button=no' }

/** Device=mobile, Orientation=right (2342:17549): the grid's last five columns, the list first. */
export const MobileRight: Story = { ...variant(MOBILE, { orientation: 'right', copy: [77, 297], list: [77, 297], padding: 80, height: 574, first: 'list' }), name: 'Device=mobile, Orientation=right' }
export const MobileRightDark: Story = { ...inDark(MobileRight), name: 'Device=mobile, Orientation=right (Dark)' }
export const MobileRightNoButton: Story = { ...noButton(MOBILE, 'right'), name: 'Device=mobile, Orientation=right, Show Button=no' }

/** Device=desktop, Orientation=center (2342:17555): the middle 12 columns, the list above the words, everything centred. */
export const DesktopCenter: Story = { ...variant(DESKTOP, { orientation: 'center', copy: [370, 700], list: [370, 700], padding: 120, height: 604, first: 'list' }), name: 'Device=desktop, Orientation=center' }
export const DesktopCenterDark: Story = { ...inDark(DesktopCenter), name: 'Device=desktop, Orientation=center (Dark)' }
export const DesktopCenterNoButton: Story = { ...noButton(DESKTOP, 'center'), name: 'Device=desktop, Orientation=center, Show Button=no' }

/** Device=mobile, Orientation=center (2342:17572): the grid's whole width, everything centred. */
export const MobileCenter: Story = { ...variant(MOBILE, { orientation: 'center', copy: [16, 358], list: [16, 358], padding: 80, height: 554, first: 'list' }), name: 'Device=mobile, Orientation=center' }
export const MobileCenterDark: Story = { ...inDark(MobileCenter), name: 'Device=mobile, Orientation=center (Dark)' }
export const MobileCenterNoButton: Story = { ...noButton(MOBILE, 'center'), name: 'Device=mobile, Orientation=center, Show Button=no' }

/** The Experience's own: two paragraphs, 8px apart beyond their lines, and a line of the list too long for a phone, which wraps. */
export const TheExperience: Story = {
  name: "The Experience's words (mobile)",
  globals: MOBILE,
  args: { ...MORE_THAN_A_SAUNA },
  play: async ({ canvas, canvasElement }) => {
    const { text } = parts(canvasElement)
    const lines = canvas.getAllByRole('listitem')
    await fontsIn(text, lines[0]!)
    await expect(getComputedStyle(text.querySelectorAll('p')[1]!).marginTop).toBe('8px')
    await expect(box(lines[3]!).height).toBeGreaterThan(box(lines[0]!).height * 2)
    await expect(near(box(lines[4]!).top - box(lines[3]!).bottom)).toBe(24)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
}

/** Each part can be left out: a list alone, and words alone, each where it stands with the other. */
export const ListOnly: Story = {
  name: 'The list alone',
  globals: DESKTOP,
  args: { text: [], button: null },
  play: async ({ canvas, canvasElement }) => {
    const { section, copy, list } = parts(canvasElement)
    await fontsIn(canvas.getAllByRole('listitem')[0]!)
    await expect(copy).toBeNull()
    await expect([near(box(list).left), near(box(list).top - box(section).top), near(box(section).bottom - box(list).bottom)]).toEqual([901, 120, 120])
  },
}
export const WordsOnly: Story = {
  name: 'The words alone',
  globals: DESKTOP,
  args: { list: [], text: SAMPLE_PARAGRAPHS },
  play: async ({ canvas, canvasElement }) => {
    const { section, copy, text } = parts(canvasElement)
    await fontsIn(text)
    await expect(canvas.queryByRole('list')).toBeNull()
    await expect([near(box(copy).left), near(box(section).bottom - box(copy).bottom)]).toEqual([134, 120])
  },
}

/** WQ81: on Fjord, the section carries the theme and stands on its Surface/Primary; WQ83: its Section ID is its id. */
export const ThemeAndSectionId: Story = {
  name: 'Theme=Fjord, with a Section ID',
  globals: DESKTOP,
  args: { theme: 'fjord', sectionId: 'facilities' },
  play: async ({ canvasElement }) => {
    const { section, list } = parts(canvasElement)
    await expect([section.dataset.theme, section.id]).toEqual(['fjord', 'facilities'])
    await expect([getComputedStyle(section).backgroundColor, getComputedStyle(list).color]).toEqual(['rgb(167, 187, 200)', 'rgb(34, 34, 34)'])
  },
}
