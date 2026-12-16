import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { useState, type ReactNode } from 'react'
import { expect, userEvent, waitFor, within } from 'storybook/test'

import { EventPageView } from '@/components/events/EventPageView'
import { SAMPLE_EVENT, SAMPLE_EVENT_LIST, SAMPLE_LIST_ADDRESS, SAMPLE_OTHER_EVENTS } from '@/components/events/sample-events'
import { BagPanel } from '@/components/frame/BagPanel'
import { NewsletterForm } from '@/components/frame/NewsletterForm'
import { NON_MEMBER_BAG, NON_MEMBER_QUOTE } from '@/components/modules/bag/sample-bag'
import { ContactForm } from '@/components/modules/content/ContactForm'
import { Memberships } from '@/components/modules/content/Memberships'
import { PageHeader } from '@/components/modules/content/PageHeader'
import { paragraphs } from '@/components/modules/content/sample-article'
import { SAMPLE_MEMBERSHIP_CARDS, SAMPLE_NOTE, SAMPLE_PASS_CARDS } from '@/components/modules/content/sample-memberships'
import { SessionPasses } from '@/components/modules/content/SessionPasses'
import { TextBlock } from '@/components/modules/content/TextBlock'
import { UpcomingEvents } from '@/components/modules/content/UpcomingEvents'
import { GiftCardPageView } from '@/components/shop/GiftCardPageView'
import { ProductPageView } from '@/components/shop/ProductPageView'
import { SAMPLE_GIFT_CARD, SAMPLE_PRODUCT, SAMPLE_SIMILAR } from '@/components/shop/sample-shop'
import { OverlayTexture } from '@/components/ui/media/Overlay'
import { SiteLink } from '@/components/ui/SiteLink'
import { choose } from '@/lib/consent/consent'
import { CONTACT_COPY } from '@/lib/contact/form'
import { bagStore } from '@/lib/shop/bag'
import { OTHER_PROMPT } from '@/lib/shop/gift-card'

import { Analytics } from './Analytics'
import { heardByMeta, heardEvents, heardNames, heardText, listenToAnalytics } from './story-ear'

// Brief W106, part 2: what the site's own parts tell Google Analytics, from the real parts with nothing of Google's
// loaded (./story-ear.ts). The booking panel's, the checkout's and the confirmation's are with their own stories; the
// rules for what may be sent at all are lib/analytics/analytics.test.ts. There is nothing here to look at.

const meta = {
  title: 'Analytics/What is sent',
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true, navigation: { pathname: '/exclusive-hire' } } },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  beforeEach: () => {
    const stop = listenToAnalytics()
    // A link pressed here goes nowhere: what it sends is all that is asked.
    const stay = (event: MouseEvent) => event.target instanceof Element && event.target.closest('a[href]') && event.preventDefault()
    window.addEventListener('click', stay, true)
    return () => {
      stop()
      window.removeEventListener('click', stay, true)
      bagStore.setState({ items: [], added: null })
    }
  },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const PLAIN = { theme: null, sectionId: null } as const

const Site = ({ children }: { children: ReactNode }) => (
  <>
    <Analytics />
    <OverlayTexture />
    <main>{children}</main>
  </>
)

/** Every button the modules draw: its words, where it goes, its module and place on the page, and the journey it starts. */
export const ButtonsAndCardLinks: Story = {
  name: 'Every button and card link of a module: cta_click',
  render: () => (
    <Site>
      <PageHeader title="Exclusive Hire" intro={paragraphs('Good company.')} layout="split" buttons={[{ key: 'one', text: 'Contact us', href: '/contact?subject=exclusive-hire' }]} {...PLAIN} />
      <TextBlock heading="Private Sauna Hire" text={paragraphs('Birthdays and celebrations.')} button={{ text: 'Book a Private Session', href: '/book' }} align="left" {...PLAIN} />
      <UpcomingEvents cards={SAMPLE_EVENT_LIST} heading="Upcoming Events" id="events" />
      <section data-module="text-block">
        <p>
          Write to <a href="mailto:bob@gmail.com">bob@gmail.com</a>
        </p>
        <a href="mailto:bob@gmail.com">bob@gmail.com</a>
      </section>
      <SiteLink href="/shop">Outside a module</SiteLink>
    </Site>
  ),
  play: async ({ canvas, canvasElement }) => {
    // The page is the window's own address, which is Storybook's here: lib/analytics/analytics.test.ts holds how it is sent.
    const seen = () => heardEvents('cta_click')
    const sent = { name: 'cta_click', page: expect.stringMatching(/^\//) as unknown }
    await userEvent.click(canvas.getByRole('link', { name: 'Contact us' }))
    await expect(seen().at(-1)).toEqual({ ...sent, cta_text: 'Contact us', cta_destination: '/contact', module: 'page-header', position: 1, journey: 'private_hire' })
    await userEvent.click(canvas.getByRole('link', { name: 'Book a Private Session' }))
    await expect(seen().at(-1)).toEqual({ ...sent, cta_text: 'Book a Private Session', cta_destination: '/book', module: 'text-block', position: 2, journey: 'session' })
    const card = canvasElement.querySelector('[data-module="upcoming-events"] a[href]') as HTMLAnchorElement
    await userEvent.click(card)
    await expect(seen().at(-1)).toEqual({ ...sent, cta_text: SAMPLE_EVENT_LIST[0]!.name, cta_destination: SAMPLE_EVENT_LIST[0]!.href, module: 'upcoming-events', position: 3, journey: 'event' })
    // An email link is counted as one, without its address; a link in a sentence, or outside every module, isn't.
    const [inWords, alone] = canvas.getAllByRole('link', { name: 'bob@gmail.com' })
    await userEvent.click(inWords!)
    await userEvent.click(canvas.getByRole('link', { name: 'Outside a module' }))
    await expect(seen()).toHaveLength(3)
    await userEvent.click(alone!)
    await expect(seen().at(-1)).toEqual({ ...sent, cta_text: 'Email', cta_destination: 'email', module: 'text-block', position: 4, journey: 'other' })
    await expect(heardText()).not.toContain('gmail')
  },
}

function PageDrawnAgain() {
  const [times, setTimes] = useState(1)
  return (
    <>
      <Analytics key={times} />
      <main className="p-16">
        <button type="button" onClick={() => setTimes((now) => now + 1)}>
          Draw it again
        </button>
      </main>
    </>
  )
}
/** A page's view once, however often the page is drawn. */
export const PageViewOnce: Story = {
  name: 'A page view: once for the page',
  render: () => <PageDrawnAgain />,
  play: async ({ canvas }) => {
    await waitFor(() => expect(heardNames()).toEqual(['page_view']))
    await userEvent.click(canvas.getByRole('button', { name: 'Draw it again' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Draw it again' }))
    await expect(heardNames()).toEqual(['page_view'])
  },
}

/** Without the visitor's yes the same page and the same presses send nothing. */
export const NothingWithoutAYes: Story = {
  name: 'Performance cookies refused: nothing at all',
  beforeEach: () => listenToAnalytics(false),
  render: () => (
    <Site>
      <ProductPageView view={SAMPLE_PRODUCT} similar={SAMPLE_SIMILAR} readSizes={null} reducedMotion />
    </Site>
  ),
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole('radio', { name: 'M' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Add to bag' }))
    await userEvent.click(canvasElement.querySelector('[data-shop="similar"] a[href]') as HTMLAnchorElement)
    await expect(bagStore.getState().items).toHaveLength(1)
    await expect(heardNames()).toEqual([])
  },
}

const TEE = { item_id: 'tee-brown', item_name: 'The Paddock T-Shirt', item_category: 'shop', price: 45, quantity: 1 }

/** A product's page: seen, a size chosen, put in the bag; then the row beneath it, and a card followed from it. */
export const AProduct: Story = {
  name: 'A product: view_item, item_option_chosen, add_to_cart, view_item_list, select_item',
  render: () => (
    <Site>
      <ProductPageView view={SAMPLE_PRODUCT} similar={SAMPLE_SIMILAR} readSizes={null} reducedMotion />
    </Site>
  ),
  play: async ({ canvas, canvasElement }) => {
    const button = canvas.getByRole('button', { name: 'Add to bag' })
    await waitFor(() => expect(heardEvents('view_item')).toEqual([{ name: 'view_item', currency: 'GBP', value: 45, items: [TEE], journey: 'shop' }]))
    // Pressed with no size: nothing is in the bag, so nothing is sent.
    await userEvent.click(button)
    await expect(heardEvents('add_to_cart')).toEqual([])
    await userEvent.click(canvas.getByRole('radio', { name: 'M' }))
    await expect(heardEvents('item_option_chosen')).toEqual([{ name: 'item_option_chosen', item_id: 'tee-brown', item_name: 'The Paddock T-Shirt', option: 'size', choice: 'M', journey: 'shop' }])
    await userEvent.click(button)
    await expect(heardEvents('add_to_cart')).toEqual([{ name: 'add_to_cart', currency: 'GBP', value: 45, items: [{ ...TEE, item_variant: 'M' }], journey: 'shop' }])
    await expect(heardEvents('view_item')).toHaveLength(1)

    const row = canvasElement.querySelector('[data-shop="similar"]') as HTMLElement
    row.scrollIntoView({ behavior: 'instant' })
    await waitFor(() => expect(heardEvents('view_item_list')).toHaveLength(1))
    const [list] = heardEvents('view_item_list')
    await expect(list).toMatchObject({ item_list_name: 'Similar merch', journey: 'shop' })
    await expect((list!.items as { item_id: string; index: number }[]).map((item) => [item.item_id, item.index])).toEqual(SAMPLE_SIMILAR.map((card, index) => [card.id, index + 1]))
    const second = SAMPLE_SIMILAR[1]!
    await userEvent.click(row.querySelector(`a[href="${second.href}"]`) as HTMLAnchorElement)
    await expect(heardEvents('select_item')).toEqual([
      { name: 'select_item', item_list_name: 'Similar merch', items: [{ item_id: second.id, item_name: second.name, item_category: 'shop', price: 45, item_list_name: 'Similar merch', index: 2 }], journey: 'shop' },
    ])
    window.scrollTo({ top: 0, behavior: 'instant' })
  },
}

/** W109: the same page for a visitor who allows advertising alone: the Meta Pixel's own events, and none to Google Analytics. */
export const AProductForMeta: Story = {
  name: 'W109, advertising allowed alone: a product, for the Meta Pixel',
  beforeEach: () => listenToAnalytics(false, true),
  render: () => (
    <Site>
      <ProductPageView view={SAMPLE_PRODUCT} similar={SAMPLE_SIMILAR} readSizes={null} reducedMotion />
    </Site>
  ),
  play: async ({ canvas }) => {
    const tee = { content_ids: ['tee-brown'], content_type: 'product', content_name: 'The Paddock T-Shirt', value: 45, currency: 'GBP' }
    await waitFor(() => expect(heardByMeta()).toEqual([{ name: 'PageView', params: {} }, { name: 'ViewContent', params: tee }]))
    await userEvent.click(canvas.getByRole('radio', { name: 'M' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Add to bag' }))
    await expect(heardByMeta().slice(2)).toEqual([{ name: 'AddToCart', params: tee }])
    await expect(heardNames()).toEqual([])
  },
}

/** W109: advertising allowed later, with the page still open: the Meta Pixel is told of the page and the product then, and Google Analytics nothing again. */
export const AdvertisingAllowedLater: Story = {
  name: 'W109, advertising allowed later on the same page: sent then, once',
  render: () => (
    <Site>
      <ProductPageView view={SAMPLE_PRODUCT} similar={SAMPLE_SIMILAR} readSizes={null} reducedMotion />
    </Site>
  ),
  play: async () => {
    await waitFor(() => expect(heardNames()).toEqual(['page_view', 'view_item']))
    await expect(heardByMeta()).toEqual([])
    choose({ performance: true, advertising: true })
    await waitFor(() => expect(heardByMeta().map((one) => one.name)).toEqual(['PageView', 'ViewContent']))
    choose({ performance: true, advertising: true })
    await new Promise((done) => window.setTimeout(done, 100))
    await expect(heardByMeta()).toHaveLength(2)
    await expect(heardNames()).toEqual(['page_view', 'view_item'])
  },
}

/** An event's page, with two places put in the bag. */
export const AnEvent: Story = {
  name: 'An event: view_item, add_to_cart for the places chosen',
  render: () => (
    <Site>
      <EventPageView view={SAMPLE_EVENT} others={SAMPLE_OTHER_EVENTS} listAddress={SAMPLE_LIST_ADDRESS} readLive={null} reducedMotion />
    </Site>
  ),
  play: async ({ canvas }) => {
    await waitFor(() => expect(heardEvents('view_item')).toMatchObject([{ value: 25, journey: 'event', items: [{ item_id: 'event-aufguss', item_category: 'event', price: 25, quantity: 1 }] }]))
    await userEvent.click(canvas.getByRole('button', { name: 'One more' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Add to bag' }))
    await expect(heardEvents('add_to_cart')).toMatchObject([{ value: 50, items: [{ item_id: 'event-aufguss', price: 25, quantity: 2 }] }])
    await expect(heardEvents('view_item')).toHaveLength(1)
  },
}

/** The gift card: the amount chosen, an amount typed (one choice, however many figures), and nothing of who it is for. */
export const TheGiftCard: Story = {
  name: 'The gift card: the amount and how it is sent, never who it is for',
  render: () => (
    <Site>
      <GiftCardPageView view={SAMPLE_GIFT_CARD} format="digital" showAddress={() => undefined} reducedMotion />
    </Site>
  ),
  play: async ({ canvas }) => {
    await waitFor(() => expect(heardEvents('view_item')).toHaveLength(1))
    await userEvent.click(canvas.getByRole('radio', { name: '£30' }))
    await userEvent.click(canvas.getByRole('radio', { name: 'Other' }))
    await userEvent.type(canvas.getByRole('textbox', { name: OTHER_PROMPT }), '125')
    await expect(heardEvents('item_option_chosen').map((one) => [one.option, one.choice, one.journey])).toEqual([
      ['amount', '30.00', 'gift_card'],
      ['amount', 'other', 'gift_card'],
    ])
    await userEvent.click(canvas.getByRole('radio', { name: 'Physical' }))
    await expect(heardEvents('item_option_chosen').at(-1)).toMatchObject({ option: 'format', choice: 'physical' })
  },
}

/** The plans and the passes: each list seen, how they are billed, the level chosen, and the one put in the bag. */
export const PlansAndPasses: Story = {
  name: 'Memberships and passes: billing, level, add_to_cart',
  render: () => (
    <Site>
      <Memberships heading="Memberships" saveUpTo={16} cards={SAMPLE_MEMBERSHIP_CARDS} note={SAMPLE_NOTE} theme={null} sectionId="memberships" />
      <SessionPasses heading="Session passes" cards={SAMPLE_PASS_CARDS} theme={null} sectionId="passes" />
    </Site>
  ),
  play: async ({ canvasElement }) => {
    const plans = canvasElement.querySelector('[data-module="memberships"]') as HTMLElement
    const passes = canvasElement.querySelector('[data-module="session-passes"]') as HTMLElement
    await waitFor(() => expect(heardEvents('view_item_list')[0]).toMatchObject({ item_list_name: 'Memberships', journey: 'membership' }))
    const firstCard = within(plans.querySelector('article[data-plan-card]') as HTMLElement)
    await userEvent.click(within(plans.querySelector('[data-toggle]') as HTMLElement).getByRole('radio', { name: /Yearly/ }))
    await expect(heardEvents('item_option_chosen').at(-1)).toMatchObject({ option: 'billing', choice: 'yearly', journey: 'membership' })
    await userEvent.click(firstCard.getByRole('radio', { name: /All-Access/ }))
    await expect(heardEvents('item_option_chosen').at(-1)).toMatchObject({ item_id: 'plan-foal-all', item_name: 'Foal', option: 'plan' })
    await userEvent.click(firstCard.getByRole('button'))
    await expect(heardEvents('add_to_cart').at(-1)).toMatchObject({ value: 630, journey: 'membership', items: [{ item_id: 'plan-foal-all', item_name: 'All-Access - Foal', item_category: 'membership', item_variant: 'yearly', price: 630, quantity: 1 }] })

    passes.scrollIntoView({ behavior: 'instant' })
    await waitFor(() => expect(heardEvents('view_item_list').at(-1)).toMatchObject({ item_list_name: 'Session passes', journey: 'pass' }))
    const pass = passes.querySelector('article[data-plan-card]') as HTMLElement
    await userEvent.click(within(pass).getByRole('button'))
    await expect(heardEvents('add_to_cart').at(-1)).toMatchObject({ journey: 'pass', items: [{ item_category: 'pass', quantity: 1 }] })
    window.scrollTo({ top: 0, behavior: 'instant' })
  },
}

/** W109: the plans and the passes have no page each: each list seen is what is looked at; then the one put in the bag, and the two forms. */
export const PlansPassesAndFormsForMeta: Story = {
  name: 'W109, both allowed: plans, passes and the two forms, for the Meta Pixel',
  beforeEach: () => listenToAnalytics(true, true),
  render: () => (
    <Site>
      <Memberships heading="Memberships" saveUpTo={16} cards={SAMPLE_MEMBERSHIP_CARDS} note={SAMPLE_NOTE} theme={null} sectionId="memberships" />
      <SessionPasses heading="Session passes" cards={SAMPLE_PASS_CARDS} theme={null} sectionId="passes" />
      <NewsletterForm subscribe={async () => ({ ok: true })} />
      <ContactForm email="info@thepaddockwellnessclub.co.uk" phone={null} address={null} send={async () => 'sent'} askToken={async () => 'a-token'} />
    </Site>
  ),
  play: async ({ canvas, canvasElement }) => {
    const plans = canvasElement.querySelector('[data-module="memberships"]') as HTMLElement
    const passes = canvasElement.querySelector('[data-module="session-passes"]') as HTMLElement
    await waitFor(() => expect(heardByMeta('ViewContent')[0]).toMatchObject({ params: { content_name: 'Memberships', content_type: 'product', currency: 'GBP' } }))
    await userEvent.click(within(plans.querySelector('article[data-plan-card]') as HTMLElement).getByRole('button'))
    const [plan] = heardEvents('add_to_cart')
    await expect(heardByMeta('AddToCart')).toMatchObject([{ params: { content_ids: [(plan!.items as { item_id: string }[])[0]!.item_id], value: plan!.value, currency: 'GBP' } }])
    passes.scrollIntoView({ behavior: 'instant' })
    await waitFor(() => expect(heardByMeta('ViewContent').map((one) => one.params.content_name)).toEqual(['Memberships', 'Session passes']))
    await userEvent.click(within(passes.querySelector('article[data-plan-card]') as HTMLElement).getByRole('button'))
    await expect(heardByMeta('AddToCart')).toHaveLength(2)

    await userEvent.type(canvas.getByRole('textbox', { name: 'Enter your email address' }), 'bob@gmail.com{Enter}')
    await waitFor(() => expect(heardByMeta('Lead')).toEqual([{ name: 'Lead', params: { content_name: 'newsletter' } }]))
    await userEvent.type(canvas.getByRole('textbox', { name: CONTACT_COPY.name }), 'Bob Test')
    await userEvent.type(canvas.getByRole('textbox', { name: CONTACT_COPY.email }), 'bob@gmail.com')
    await userEvent.selectOptions(canvas.getByRole('combobox', { name: CONTACT_COPY.subject }), 'exclusive-hire')
    await userEvent.type(canvas.getByRole('textbox', { name: CONTACT_COPY.message }), 'Can I bring a towel?')
    await userEvent.click(canvas.getByRole('button', { name: CONTACT_COPY.send }))
    await waitFor(() => expect(heardByMeta('Lead').at(-1)).toEqual({ name: 'Lead', params: { content_name: 'contact' } }))
    await expect(JSON.stringify(heardByMeta())).not.toMatch(/bob|gmail|towel/i)
    window.scrollTo({ top: 0, behavior: 'instant' })
  },
}

/** The bag, seen with the Worker's prices; a line taken out of it. The gift card's recipient stays in the browser. */
export const TheBag: Story = {
  name: 'The bag: view_cart once an opening, remove_from_cart',
  render: () => <BagPanel open onClose={() => undefined} onEditBooking={() => undefined} ask={async () => NON_MEMBER_QUOTE} token={async () => null} />,
  beforeEach: () => {
    bagStore.setState({ items: NON_MEMBER_BAG })
  },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(heardNames()).toEqual(['view_cart']))
    await expect(heardEvents('view_cart')[0]).toMatchObject({ currency: 'GBP', value: 153, journey: 'session' })
    const tee = canvasElement.querySelector('[data-bag-line="product"]') as HTMLElement
    await userEvent.click(within(tee).getByRole('button', { name: /remove/i }))
    await expect(heardEvents('remove_from_cart')).toEqual([{ name: 'remove_from_cart', currency: 'GBP', value: 45, items: [{ item_id: 'product-tee-brown', item_name: 'The Paddock T-Shirt', item_category: 'shop', item_variant: 'Medium', price: 45, quantity: 1 }], journey: 'shop' }])
    await expect(heardEvents('view_cart')).toHaveLength(1)
    await expect(heardText()).not.toMatch(/Sam|gmail|birthday/)
  },
}

/** The two forms: that one was sent, and what a message was about; nothing that was typed. */
export const TheForms: Story = {
  name: 'The newsletter and the contact form: sign_up, generate_lead',
  render: () => (
    <Site>
      <NewsletterForm subscribe={async (email) => (email.includes('@') ? { ok: true } : { ok: false, message: 'Enter a valid email address.' })} />
      <ContactForm email="info@thepaddockwellnessclub.co.uk" phone={null} address={null} send={async () => 'sent'} askToken={async () => 'a-token'} />
    </Site>
  ),
  play: async ({ canvas }) => {
    const address = canvas.getByRole('textbox', { name: 'Enter your email address' })
    await userEvent.type(address, 'bob{Enter}')
    await canvas.findByText('Enter a valid email address.')
    await expect(heardEvents('sign_up')).toEqual([])
    await userEvent.type(address, '@gmail.com{Enter}')
    await waitFor(() => expect(heardEvents('sign_up')).toEqual([{ name: 'sign_up', method: 'newsletter', journey: 'other' }]))
    await userEvent.type(canvas.getByRole('textbox', { name: CONTACT_COPY.name }), 'Bob Test')
    await userEvent.type(canvas.getByRole('textbox', { name: CONTACT_COPY.email }), 'bob@gmail.com')
    await userEvent.selectOptions(canvas.getByRole('combobox', { name: CONTACT_COPY.subject }), 'exclusive-hire')
    await userEvent.type(canvas.getByRole('textbox', { name: CONTACT_COPY.message }), 'Can I bring a towel?')
    await expect(heardEvents('generate_lead')).toEqual([])
    await userEvent.click(canvas.getByRole('button', { name: CONTACT_COPY.send }))
    await waitFor(() => expect(heardEvents('generate_lead')).toEqual([{ name: 'generate_lead', subject: 'exclusive-hire', journey: 'private_hire' }]))
    await expect(heardText()).not.toMatch(/bob|gmail|towel/i)
  },
}
