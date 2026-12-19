import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import type { ReactNode } from 'react'
import { expect } from 'storybook/test'

import { Header } from '@/components/frame/Header'
import { HeaderLogo } from '@/components/frame/HeaderLogo'
import { SAMPLE_FRAME } from '@/components/frame/sample-content'
import type { GalleryCarouselItem, GalleryScrollItem, ModulePicture } from '@/lib/modules/content'

import { AccordionList } from './content/AccordionList'
import { AddOnFeature } from './content/AddOnFeature'
import { ArticleCopy } from './content/ArticleCopy'
import { ArticleHeader } from './content/ArticleHeader'
import { ArticleImage } from './content/ArticleImage'
import { ArticleImagePair } from './content/ArticleImagePair'
import { ArticleImageSplit } from './content/ArticleImageSplit'
import { BackgroundScroll } from './content/BackgroundScroll'
import { Facilities } from './content/Facilities'
import { GalleryCarousel } from './content/GalleryCarousel'
import { GalleryScroll } from './content/GalleryScroll'
import { HeroMedia } from './content/HeroMedia'
import { PageHeader } from './content/PageHeader'
import { ANTIDOTE, MUCK_IN, paragraphs, POST_DATE, POST_INTRO, POST_TITLE, richText, sampleMedia, SEASONS, SEASONS_CHANGE, WOODS } from './content/sample-article'
import { COUNTRYSIDE, FACILITY_ROWS, MORE_THAN_A_SAUNA, SMOOTHIES } from './content/sample-experience'
import { SAMPLE_PICTURE } from './content/sample-media'
import { SectionSpacer } from './content/SectionSpacer'
import { box, DESKTOP, MOBILE, near } from './content/story-parts'
import { TextBlock } from './content/TextBlock'
import { TextList } from './content/TextList'
import { TextMediaSmoothie } from './content/TextMediaSmoothie'
import { TextMediaSticky } from './content/TextMediaSticky'

// W95: each content page of Figma's 03 Designs - Stage 2 made from the modules alone, in Figma's order and with Figma's
// words, as an editor will make it in Sanity: Exclusive Hire (2167:35727), Smoothies (1340:36858), Our Story
// (1483:5646) and the Blog post mockup (1340:37261), with their phones. W98: and The Experience (1340:35856). The pictures
// are stand-ins.

const meta = {
  title: 'Modules/Content pages',
  parameters: { padded: false, layout: 'fullscreen', nextjs: { appDirectory: true, navigation: { pathname: '/blog/more-than-hot-and-cold' } } },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const PLAIN = { theme: null, sectionId: null } as const
const UPRIGHT = sampleMedia(400, 500)

const carousel = (key: string, width: number, height: number): GalleryCarouselItem => ({ key, ...sampleMedia(width, height, `Picture ${key}`), shape: { phone: width / height, desktop: width / height } })
const GALLERY = [carousel('one', 400, 500), carousel('two', 500, 400), carousel('three', 400, 500), carousel('four', 500, 400)]

const hero = <HeroMedia picture={SAMPLE_PICTURE} video={null} button={null} reducedMotion />
const spacer = <SectionSpacer {...PLAIN} />
const gallery = <GalleryCarousel items={GALLERY} {...PLAIN} reducedMotion />
const accordions = (heading: string, questions: string[]) => <AccordionList heading={heading} padding items={questions.map((question) => ({ key: question, question, answer: richText('An answer.') }))} {...PLAIN} />

/** The page's modules, with each one's top and foot on the page. */
const modulesIn = (canvasElement: HTMLElement) => [...canvasElement.querySelectorAll<HTMLElement>('main > [data-module]')].map((section) => ({ kind: section.dataset.module, height: near(box(section).height) }))

/** A page's modules one after the other, each straight after the last; one h1; nothing wider than the window. */
const page = (globals: typeof DESKTOP, modules: ReactNode, kinds: string[]): Story => ({
  globals,
  render: () => <main>{modules}</main>,
  play: async ({ canvas, canvasElement }) => {
    await document.fonts.ready
    await expect(modulesIn(canvasElement).map((one) => one.kind)).toEqual(kinds)
    await expect(canvas.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth)
  },
})

const exclusiveHire = (
  <>
    <PageHeader
      title="Exclusive Hire"
      intro={paragraphs('Good company. Open countryside. A little time away from it all.', 'Whether you’re celebrating something special, bringing your team together or simply looking for a different kind of gathering, make The Paddock your own.')}
      layout="split"
      buttons={[]}
      {...PLAIN}
    />
    {gallery}
    {spacer}
    <TextMediaSticky
      heading="Corporate Wellness & Team Away Days"
      text={paragraphs('An alternative to the usual office away day. Bring colleagues together for sauna, cold plunges, relaxation and optional guided wellness experiences.')}
      button={{ text: 'Contact us', href: '/contact' }}
      media={UPRIGHT}
      size="small"
      flip
      {...PLAIN}
      reducedMotion
    />
    <TextMediaSticky
      heading="Bespoke Gatherings & Brand Experiences"
      text={paragraphs('Wellness workshops, sports clubs, creators, brand collaborations and intimate events, tailored around what the group needs.')}
      button={{ text: 'Contact us', href: '/contact' }}
      media={UPRIGHT}
      size="small"
      flip={false}
      {...PLAIN}
      reducedMotion
    />
    <TextBlock
      heading="Private Sauna Hire"
      text={paragraphs('Birthdays, celebrations, friendship groups and family gatherings. Exclusive use of the sauna and cold plunges, with straightforward 60- and 120-minute booking options and prices.')}
      button={{ text: 'Book a Private Session', href: '/book' }}
      align="left"
      {...PLAIN}
    />
    {hero}
    {accordions('Private Hire & Event Info', ['Beyond the Sauna', 'On Our Doorstep', 'Rooted in Local', 'Make The Paddock Your Own'])}
  </>
)
const HIRE_KINDS = ['page-header', 'gallery-carousel', 'section-spacer', 'text-media-sticky', 'text-media-sticky', 'text-block', 'hero', 'accordion-list']

const INGREDIENTS = 'Chocolate, Banana, Supernova, Peanut Butter, Chia Seeds, Dates, Milk (Whole/Almond)'
const smoothie = (name: string, text: string, flip: boolean) => <TextMediaSmoothie name={name} text={paragraphs(text)} ingredients={INGREDIENTS} media={UPRIGHT} flip={flip} {...PLAIN} reducedMotion />

const smoothies = (
  <>
    <PageHeader
      title="Our Bespoke Smoothies"
      intro={paragraphs('Each of our smoothies are focused on Paddock’s mission for wellness, made with whole ingredients and featuring @supernova.living wellness powder for extra goodness. We have 3 flavours to choose from, and we’ve kept the names local, taking inspiration from the moorland we call home.')}
      layout="split"
      buttons={[]}
      {...PLAIN}
    />
    {hero}
    {smoothie('High Brown Knoll.', 'Named after one of the highest moorland summits overlooking Hebden Bridge. An area with rich, russet-coloured heather, peat, and bracken that blanket the open Yorkshire moors. It’s a bold, earthy landmark and smoothy to match.', false)}
    {smoothie('Tom Tittiman.', 'Named after the rugged moorland ridge rising high above Hebden Bridge. An area carpeted in wild purple heather, lilac bellflowers, and dark bilberry bushes across the windswept hills. The only difference is ours blooms all year round.', true)}
    {smoothie('Lumb Falls.', 'Named after the secluded waterfall tucked into the wooded valley just north of Hebden Bridge. An area draped in lush emerald moss, vibrant ferns, and deep leafy canopies that surround the cool plunge pool. This fresh, vibrant landmark is now in a cup to go!', false)}
    <TextBlock
      heading="Simply add them on"
      text={paragraphs('Add them to your order and we can have them prepped for your arrival. If you have any preferences to ingredients listed. Simply add a comment on your order. Book your experience and try out sensational smoothies today.')}
      button={{ text: 'Book Your Experience', href: '/book' }}
      buttonStyle="primary"
      align="center"
      {...PLAIN}
    />
  </>
)
const SMOOTHIE_KINDS = ['page-header', 'hero', 'text-media-smoothie', 'text-media-smoothie', 'text-media-smoothie', 'text-block']

const noted = (key: string, shape: GalleryScrollItem['shape']): GalleryScrollItem => ({ key, note: 'Name', shape, ...(shape === 'landscape' ? sampleMedia(500, 400, `Picture ${key}`) : sampleMedia(400, 500, `Picture ${key}`)) })
const STORY_GALLERY = [noted('1', 'landscape'), noted('2', 'portrait'), noted('3', 'landscape'), noted('4', 'landscape'), noted('5', 'portrait'), noted('6', 'landscape'), noted('7', 'portrait')]

/** Our Story's large image, cut 3 by 2 for a desktop and 4 by 5 for a phone. */
const LARGE: ModulePicture = { picture: { desktop: sampleMedia(600, 400).picture.desktop, mobile: sampleMedia(400, 500).picture.mobile, alt: 'The farm' }, video: null }

const ourStory = (
  <>
    <PageHeader
      title="Our Story"
      intro={paragraphs(
        'The Paddock Wellness Club was born from a simple idea: to create a space where people can escape the pace of everyday life, reconnect with nature and take a little time for themselves.',
        'Our story begins on our family farm, nestled in the hills above Hebden Bridge. The farm has been in our family since the 1940s, with generations dedicated to working the land, raising livestock and breeding Welsh ponies for over 50 years.',
      )}
      layout="stacked"
      buttons={[]}
      largeMedia={LARGE}
      smallMedia={sampleMedia(400, 500, 'Henry')}
      {...PLAIN}
      reducedMotion
    />
    {spacer}
    <TextBlock
      heading="Henry, Our Founder"
      text={paragraphs(
        'Growing up surrounded by open countryside Henry developed an appreciation for nature from an early age.',
        'Years of physical work strength training eventually led Henry to discover cold-water immersion, initially for recovery and inflammation, seeking out local cold-water pools, waterfalls and outdoor swimming spots.',
        'Bringing hot and cold together introduced Henry to contrast therapy — but also sparked an idea.',
      )}
      button={null}
      align="right"
      {...PLAIN}
    />
    {gallery}
    {spacer}
    <TextBlock
      heading="The IDea"
      text={paragraphs(
        'Rather than experiencing sauna in a dark, enclosed room, what if it could bring you closer to nature? Large windows looking across open fields, cold plunges outside and the farm and its animals surrounding the whole experience.',
        'More than a wellness space, The Paddock is the latest chapter in a family farm that has continued to evolve through generations — and a place for others to become part of its story.',
      )}
      button={{ text: 'Book your Experience', href: '/book' }}
      align="center"
      {...PLAIN}
    />
    {hero}
    <GalleryScroll items={STORY_GALLERY} {...PLAIN} reducedMotion />
    {accordions('More About The Paddock', ['Rooted in the Farm', 'Sport, the Outdoors & Building', 'A Life Outdoors', 'Bringing Hot & Cold Together', 'Where It All Came Together', 'The Next Chapter'])}
  </>
)
const STORY_KINDS = ['page-header', 'section-spacer', 'text-block', 'gallery-carousel', 'section-spacer', 'text-block', 'hero', 'gallery-scroll', 'accordion-list']

const blogPost = (
  <>
    <ArticleHeader title={POST_TITLE} intro={POST_INTRO} category="Category" date={POST_DATE} {...PLAIN} />
    {hero}
    <ArticleCopy texts={[WOODS, SEASONS]} {...PLAIN} />
    <ArticleImagePair large={UPRIGHT} small={UPRIGHT} flip={false} {...PLAIN} reducedMotion />
    <ArticleCopy texts={[ANTIDOTE]} {...PLAIN} />
    <ArticleImage media={sampleMedia(600, 400)} flip={false} {...PLAIN} reducedMotion />
    <TextBlock
      heading={null}
      text={paragraphs('Keep your eyes peeled for some new seasonal offerings at The Paddock following the team training...')}
      button={{ text: 'Book your session', href: '/book' }}
      buttonStyle="primary"
      align="center"
      {...PLAIN}
    />
    <ArticleImageSplit
      sides={[
        { media: UPRIGHT, message: { ...MUCK_IN, text: null } },
        { media: UPRIGHT, message: { ...SEASONS_CHANGE, text: null } },
      ]}
      padding
      {...PLAIN}
      reducedMotion
    />
  </>
)
const POST_KINDS = ['article-header', 'hero', 'article-copy', 'article-image-pair', 'article-copy', 'article-image', 'text-block', 'article-image-split']

const theExperience = (
  <>
    <PageHeader
      title="The Experience"
      intro={paragraphs('A Different Kind of Escape. No distractions. No rush. Just good company, open countryside and the simple pleasure of hot and cold.')}
      layout="split"
      buttons={[]}
      {...PLAIN}
    />
    {hero}
    <Facilities rows={FACILITY_ROWS} {...PLAIN} />
    <AddOnFeature heading="Our Smoothies" items={SMOOTHIES} {...PLAIN} reducedMotion={false} />
    <BackgroundScroll background={{ picture: SAMPLE_PICTURE, video: null }} {...COUNTRYSIDE} theme="dark" sectionId={null} reducedMotion={false} />
    <TextList {...MORE_THAN_A_SAUNA} orientation="left" theme="dark" sectionId={null} />
  </>
)
const EXPERIENCE_KINDS = ['page-header', 'hero', 'facilities', 'add-on-feature', 'background-scroll', 'text-list']

/**
 * W107 (WQ328): everything that sticks on a content page, under a header that stays or (`stays` off) one that slides away.
 * Each part is read every 20px of its module's way through the window; where it was most often is where it is held. Background Scroll's
 * picture fills the window either way, behind the see-through header (Wayne, 16 Dec).
 */
const sticking = (globals: typeof DESKTOP, stays: boolean, places: [module: string, top: number][]): Story => ({
  globals,
  render: () => (
    <>
      <Header stays={stays} logo={<HeaderLogo animated={false} />} menuLinks={SAMPLE_FRAME.menuLinks} />
      <main>
        <PageHeader title="A page" intro={[]} layout="stacked" buttons={[]} largeMedia={UPRIGHT} smallMedia={UPRIGHT} {...PLAIN} reducedMotion={false} />
        <TextMediaSticky heading="Words" text={paragraphs('One line.')} button={null} media={UPRIGHT} size="small" flip={false} {...PLAIN} />
        <TextMediaSmoothie name="A smoothie" text={paragraphs('One line.')} ingredients={null} media={UPRIGHT} flip={false} {...PLAIN} />
        <ArticleImagePair large={UPRIGHT} small={sampleMedia(400, 200)} flip={false} {...PLAIN} />
        <GalleryScroll items={['one', 'two', 'three'].map((key) => ({ key, ...UPRIGHT, shape: 'portrait' as const, note: `Note ${key}` }))} {...PLAIN} />
        <AddOnFeature heading="Our Smoothies" items={SMOOTHIES} {...PLAIN} />
        <BackgroundScroll background={{ picture: SAMPLE_PICTURE, video: null }} {...COUNTRYSIDE} theme="dark" sectionId={null} />
      </main>
    </>
  ),
  play: async ({ canvasElement }) => {
    await document.fonts.ready
    const stuck = [...canvasElement.querySelectorAll<HTMLElement>('main *')].filter((element) => getComputedStyle(element).position === 'sticky')
    const found = stuck.map((element): [string, number] => {
      const section = element.closest('[data-module]') as HTMLElement
      const from = window.scrollY + box(section).top - window.innerHeight
      const seen = new Map<number, number>()
      for (let on = 0; on < box(section).height + window.innerHeight; on += 20) {
        window.scrollTo(0, from + on)
        const top = Math.round(box(element).top)
        seen.set(top, (seen.get(top) ?? 0) + 1)
      }
      window.scrollTo(0, 0)
      return [section.dataset.module!, [...seen].reduce((most, one) => (one[1] > most[1] ? one : most))[0]]
    })
    await expect(found).toEqual(places)
  },
})
export const WhatSticksUnderAHeaderThatStays: Story = {
  ...sticking(DESKTOP, true, [['page-header', 289], ['text-media-sticky', 80], ['text-media-smoothie', 80], ['article-image-pair', 89], ['gallery-scroll', 73], ['add-on-feature', 73], ['background-scroll', 0], ['background-scroll', 0]]),
  name: 'What sticks, under a header that stays',
}
export const WhatSticksWithTheHeaderAway: Story = {
  ...sticking(DESKTOP, false, [['page-header', 289], ['text-media-sticky', 80], ['text-media-smoothie', 80], ['article-image-pair', 16], ['gallery-scroll', 0], ['add-on-feature', 0], ['background-scroll', 0], ['background-scroll', 0]]),
  name: 'What sticks, with a header that slides away',
}
export const WhatSticksUnderAHeaderThatStaysMobile: Story = {
  ...sticking(MOBILE, true, [['add-on-feature', 57], ['background-scroll', 0], ['background-scroll', 0]]),
  name: 'What sticks, under a header that stays (mobile)',
}

export const TheExperience: Story = page(DESKTOP, theExperience, EXPERIENCE_KINDS)
export const TheExperienceMobile: Story = { ...page(MOBILE, theExperience, EXPERIENCE_KINDS), name: 'The Experience (mobile)' }
export const ExclusiveHire: Story = page(DESKTOP, exclusiveHire, HIRE_KINDS)
export const ExclusiveHireMobile: Story = { ...page(MOBILE, exclusiveHire, HIRE_KINDS), name: 'Exclusive Hire (mobile)' }
export const Smoothies: Story = page(DESKTOP, smoothies, SMOOTHIE_KINDS)
export const SmoothiesMobile: Story = { ...page(MOBILE, smoothies, SMOOTHIE_KINDS), name: 'Smoothies (mobile)' }
export const OurStory: Story = page(DESKTOP, ourStory, STORY_KINDS)
export const OurStoryMobile: Story = { ...page(MOBILE, ourStory, STORY_KINDS), name: 'Our Story (mobile)' }
export const BlogPost: Story = { ...page(DESKTOP, blogPost, POST_KINDS), name: 'Blog post' }
export const BlogPostMobile: Story = { ...page(MOBILE, blogPost, POST_KINDS), name: 'Blog post (mobile)' }
