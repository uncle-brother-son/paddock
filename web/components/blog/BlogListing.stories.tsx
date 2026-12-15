import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { getRouter } from '@storybook/nextjs-vite/navigation.mock'
import { expect, userEvent, within } from 'storybook/test'

import { DESKTOP, MOBILE } from '@/components/modules/content/story-parts'

import { BlogListing } from './BlogListing'
import { SAMPLE_BLOG_CATEGORIES, sampleBlogListing } from './sample-posts'

const meta = {
  title: 'Blog/Listing',
  component: BlogListing,
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true } },
  args: { title: 'Blog', categories: SAMPLE_BLOG_CATEGORIES, listing: sampleBlogListing() },
} satisfies Meta<typeof BlogListing>

export default meta
type Story = StoryObj<typeof meta>

const box = (element: Element) => element.getBoundingClientRect()
const round = (value: number) => Math.round(value)
const cardsIn = (canvasElement: HTMLElement) => [...canvasElement.querySelectorAll('article')]

/** Figma "Blog list" (1340:37123): the title 240px down, "16 Items" with ALL and SORT 80px under it, then three posts to a row, 464 wide, 80px between rows, and the pages. */
export const Desktop: Story = {
  globals: DESKTOP,
  play: async ({ canvas, canvasElement }) => {
    await document.fonts.ready
    const title = canvas.getByRole('heading', { level: 1, name: 'Blog' })
    await expect([round(box(title).left) + parseFloat(getComputedStyle(title).paddingLeft), round(box(title).top)]).toEqual([24, 240])
    const toolbar = canvas.getByText('16 Items').parentElement!
    await expect(round(box(toolbar).top - box(title).bottom)).toBe(80)
    const cards = cardsIn(canvasElement)
    await expect(cards).toHaveLength(12)
    await expect(round(box(cards[0]!).top - box(toolbar).bottom)).toBe(24)
    await expect(cards.slice(0, 4).map((card) => [round(box(card).left), round(box(card).width)])).toEqual([[16, 464], [488, 464], [960, 464], [16, 464]])
    // The first row is as tall as its longest card (the first): 80px under it the next.
    await expect(round(box(cards[3]!).top - box(cards[0]!).bottom)).toBe(80)
    const category = canvas.getByRole('combobox', { name: 'Category' })
    await expect(within(category).getAllByRole('option').map((option) => option.textContent)).toEqual(['All', 'Sauna', 'The Farm'])
    const sort = canvas.getByRole('combobox', { name: 'Sort by' })
    await expect(within(sort).getAllByRole('option').map((option) => option.textContent)).toEqual(['Newest', 'Oldest'])
    await expect(canvas.getByRole('link', { name: 'Next page' }).getAttribute('href')).toBe('/blog?page=2')
  },
}

/** Figma "Blog list (mobile)" (1340:37126): 160px down, one post to a row (358 wide), 64px between rows. */
export const Mobile: Story = {
  globals: MOBILE,
  play: async ({ canvas, canvasElement }) => {
    await document.fonts.ready
    await expect(round(box(canvas.getByRole('heading', { level: 1 })).top)).toBe(160)
    const cards = cardsIn(canvasElement)
    await expect([round(box(cards[0]!).left), round(box(cards[0]!).width), round(box(cards[1]!).top - box(cards[0]!).bottom)]).toEqual([16, 358, 64])
    await expect(document.documentElement.scrollWidth).toBe(390)
  },
}

/** Choosing goes to the blog's address for it, back at its first page, without moving the page. */
export const Choosing: Story = {
  globals: DESKTOP,
  args: { listing: sampleBlogListing({ page: 2 }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('link', { name: 'Previous page' }).getAttribute('href')).toBe('/blog')
    await userEvent.selectOptions(canvas.getByRole('combobox', { name: 'Sort by' }), 'oldest')
    await expect(getRouter().push).toHaveBeenLastCalledWith('/blog?sort=oldest', { scroll: false, transitionTypes: ['page'] })
    await userEvent.selectOptions(canvas.getByRole('combobox', { name: 'Category' }), 'the-farm')
    await expect(getRouter().push).toHaveBeenLastCalledWith('/blog?category=the-farm', { scroll: false, transitionTypes: ['page'] })
  },
}

/** /blog?category=the-farm: the category's posts, its name on the control. */
export const Filtered: Story = {
  globals: DESKTOP,
  args: { listing: sampleBlogListing({ category: 'the-farm' }) },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByText('8 Items')).toBeVisible()
    await expect(cardsIn(canvasElement)).toHaveLength(8)
    await expect(canvas.getByRole('combobox', { name: 'Category' }).parentElement!.textContent).toContain('The Farm')
  },
}

/** W95b (WQ275): before the first post, no count: one line in place of the cards. */
export const NoPosts: Story = {
  name: 'No posts yet',
  globals: DESKTOP,
  args: { listing: sampleBlogListing({}, []), categories: [] },
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByText('No stories yet. Check back soon.')).toBeVisible()
    // Nor anything to sort (Wayne, 15 Dec).
    await expect(canvas.queryByText('Sort')).toBeNull()
    await expect([canvas.queryByText(/Items?$/), cardsIn(canvasElement).length, canvasElement.querySelector('section ul'), canvas.queryByRole('navigation', { name: 'Pages' })]).toEqual([null, 0, null, null])
  },
}
