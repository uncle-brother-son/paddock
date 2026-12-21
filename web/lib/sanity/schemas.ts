import { z } from 'zod'

// What each read in ./queries.ts answers, as the site uses it (W72). Sanity answers null for an empty field, so every
// optional field is nullable. The types are the schemas' own, so a read and its type can't drift apart; read.test.ts
// holds a sample document of each kind.

const text = z.string().nullable()

/** An image with its alt text ("" when decorative), and what the CDN loader needs: the size, crop and hotspot. */
export const pictureSchema = z.object({
  ref: z.string(),
  width: z.number(),
  height: z.number(),
  alt: z.string(),
  crop: z.object({ top: z.number(), bottom: z.number(), left: z.number(), right: z.number() }).nullable(),
  hotspot: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).nullable(),
})
export type Picture = z.infer<typeof pictureSchema>

/**
 * A picture or a video. `hasSound` (W73b): the editor says the video has sound, so a visitor gets a button to turn
 * it on. WQ35: a video is one film: `url` and `poster` for screens from 768px, and for narrower ones `mobileUrl`
 * and `mobilePoster` when an editor added them (null: the main file, and the main poster cropped round its
 * hotspot). WQ42: neither poster has alt text of its own (`alt` is "" on both): `description`, the editor's Video
 * Description, describes the film and its posters (lib/sanity/media.ts).
 */
export const mediaSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('image'), image: pictureSchema }),
  z.object({
    kind: z.literal('video'),
    url: z.string(),
    mobileUrl: text,
    poster: pictureSchema,
    mobilePoster: pictureSchema.nullable(),
    description: z.string(),
    captionsUrl: text,
    hasSound: z.boolean(),
  }),
])
export type Media = z.infer<typeof mediaSchema>

/**
 * The linked document of a link: null when it isn't published. `isHome` when it is the page Site settings picks.
 * `thumbnail` (W82, WQ90): a page's picture or video for the menu; an event and a blog post (W95b) have none.
 */
const linkedDocumentSchema = z.object({
  type: z.enum(['contentPage', 'infoPage', 'event', 'blogPost']),
  slug: z.string(),
  isHome: z.boolean(),
  thumbnail: mediaSchema.nullable(),
})

/**
 * Where a link goes. `linkHref` (./links.ts) makes the address, or null for a link to hide. W73b: `giftCard` is
 * /shop/gift-card, and `book` is the booking panel, whose link is /book. W80 (WQ83): `section` is a section of the
 * page the link is on, by its Section ID (`sectionId`, null for every other destination): its link is `#` and the id.
 * W95 (WQ267): `events` is the events list, /events, and `blog` the blog, /blog. W95b: `blogPost` is one post,
 * /blog/[slug], by its document, as `event` is. W102: `subject`, only on a link to the Contact page that has one, is the
 * subject its form opens with, as an editor picked it (./links.ts takes only one the form has). W106: `cookieSettings` opens
 * the cookie banner's preferences. W132: `bookView`, only on a link to the booking panel that opens its Private view.
 */
export const linkSchema = z.object({
  destination: z.enum(['page', 'event', 'blogPost', 'shop', 'giftCard', 'events', 'blog', 'book', 'cookieSettings', 'section', 'external']),
  document: linkedDocumentSchema.nullable(),
  url: text,
  sectionId: text,
  subject: z.string().optional(),
  bookView: z.literal('private').optional(),
})
export type Link = z.infer<typeof linkSchema>

const richTextBlockSchema = z.object({
  _type: z.literal('block'),
  _key: z.string(),
  style: z.literal('normal'),
  listItem: z.literal('bullet').nullable(),
  level: z.number().nullable(),
  children: z.array(z.object({ _type: z.literal('span'), _key: z.string(), text: z.string(), marks: z.array(z.string()) })),
  markDefs: z.array(z.object({ _key: z.string(), _type: z.literal('link'), link: linkSchema })),
})

/** Rich text: paragraphs and bullets of plain, bold and linked words. */
export const richTextSchema = z.array(richTextBlockSchema)
export type RichText = z.infer<typeof richTextSchema>

/**
 * W90c2 (WQ157): the text of an info page's section: rich text whose blocks may also be sub-headings (`h3`: Terms &
 * Conditions' "1.1 Making a booking"; the site numbers them from their order, lib/info/view.ts), or sub-headings with
 * no number (`h4`, W90c10: WQ173).
 */
export const sectionTextSchema = z.array(richTextBlockSchema.extend({ style: z.enum(['normal', 'h3', 'h4']) }))
export type SectionText = z.infer<typeof sectionTextSchema>

export const seoSchema = z.object({ title: text, description: text, shareImage: pictureSchema.nullable() })
export type Seo = z.infer<typeof seoSchema>

const infoPageLinkSchema = z.object({ title: z.string(), slug: z.string() })

export const siteSettingsSchema = z.object({
  siteName: z.string(),
  defaultSeo: seoSchema.nullable(),
  termsPage: infoPageLinkSchema.nullable(),
  privacyPage: infoPageLinkSchema.nullable(),
  shippingReturnsPage: infoPageLinkSchema.nullable(),
  address: z.object({ line1: text, line2: text, town: text, county: text, postcode: text }).nullable(),
  /** W102: the club's public email address, under the contact form; the form's messages go to it (server/rules/contact/club-email.ts). */
  email: text,
  phone: text,
  /** W102: the club on a map; with none, the site searches Google Maps for the address (lib/contact/info.ts). */
  mapsLink: text,
  openingHours: z.array(z.object({ days: z.array(z.string()), opens: z.string(), closes: z.string() })),
  socialLinks: z.object({ tiktok: text, instagram: text, facebook: text }).nullable(),
  newsletterHeading: text,
  newsletterText: text,
  copyrightName: text,
  /** W107 (WQ328): the header stays on screen as the page is scrolled; off until an editor turns it on. */
  keepHeader: z.boolean(),
  /** W111, item 9: the cookie banner's theme; Fjord until an editor picks another, and for anything that isn't a theme. */
  cookieBannerColour: z.enum(['light', 'dark', 'fjord', 'mud']),
})
export type SiteSettings = z.infer<typeof siteSettingsSchema>

const navLinkSchema = z.object({ key: z.string(), label: z.string(), link: linkSchema })
export type NavLink = z.infer<typeof navLinkSchema>
/**
 * A menu link. `thumbnail` (W84, WQ92): the shop's own thumbnail on a link to the shop, the gift card's on a link to
 * the gift card, and (W95b) Events Settings' and Blog Settings' on a link to the events list and to the blog; null on
 * any other link (a page's is its document's: `link.document.thumbnail`).
 */
const menuLinkSchema = navLinkSchema.extend({ thumbnail: mediaSchema.nullable() })
/** `footerGroups`: the footer's columns of links, left to right (W73). */
export const navigationSchema = z.object({
  menuLinks: z.array(menuLinkSchema),
  footerGroups: z.array(z.object({ key: z.string(), links: z.array(navLinkSchema) })),
})
export type Navigation = z.infer<typeof navigationSchema>

/**
 * W80 (WQ81, WQ83): what every module carries for its section. `theme`: one of the four modes, or null for Light,
 * the page's own. `sectionId`: the id an editor gave the section, as it was typed (lib/modules/section.ts says what
 * the site takes), or null.
 */
const sectionSettings = { theme: z.enum(['light', 'dark', 'fjord', 'mud']).nullable(), sectionId: text }

/**
 * HeroMedia module (W73b; WQ24): a picture or a video across the window, null until an editor adds one, and its
 * button, null when it is switched off or has no words. A button with no link opens the booking panel.
 */
export const heroMediaModuleSchema = z.object({
  type: z.literal('heroMedia'),
  key: z.string(),
  ...sectionSettings,
  media: mediaSchema.nullable(),
  button: z.object({ text: z.string(), link: linkSchema.nullable() }).nullable(),
})
export type HeroMediaModule = z.infer<typeof heroMediaModuleSchema>

const upcomingEventsModuleSchema = z.object({ type: z.literal('upcomingEvents'), key: z.string(), ...sectionSettings, heading: text })

/** W80: a content module's button: its words and its link. A module has none (null) without both. */
const moduleButtonSchema = z.object({ text: z.string(), link: linkSchema })
export type ModuleButtonLink = z.infer<typeof moduleButtonSchema>

/**
 * PageHeader (W80): the page's title and intro, side by side or stacked, and up to two buttons (the first two are
 * drawn). W95 (WQ269): its large image underneath and the small one that sticks beside it, each null without one.
 */
const pageHeaderModuleSchema = z.object({
  type: z.literal('pageHeader'),
  key: z.string(),
  ...sectionSettings,
  title: text,
  intro: richTextSchema,
  layout: z.enum(['split', 'stacked']),
  buttons: z.array(moduleButtonSchema.extend({ key: z.string() })),
  largeMedia: mediaSchema.nullable(),
  smallMedia: mediaSchema.nullable(),
})
export type PageHeaderModule = z.infer<typeof pageHeaderModuleSchema>

/** GalleryCarousel (W80, WQ82): its pictures and videos in order; one with no file is left out. */
const galleryCarouselModuleSchema = z.object({
  type: z.literal('galleryCarousel'),
  key: z.string(),
  ...sectionSettings,
  items: z.array(z.object({ key: z.string(), media: mediaSchema })),
})
export type GalleryCarouselModule = z.infer<typeof galleryCarouselModuleSchema>

/** AccordionList (W80): a heading and its questions, each with its answer; `padding` is Figma's Padding=yes. */
const accordionListModuleSchema = z.object({
  type: z.literal('accordionList'),
  key: z.string(),
  ...sectionSettings,
  heading: text,
  padding: z.boolean(),
  items: z.array(z.object({ key: z.string(), question: z.string(), answer: richTextSchema })),
})
export type AccordionListModule = z.infer<typeof accordionListModuleSchema>

/** TextMediaSticky (W80): a heading, text and an optional button beside a picture or video; small or big; flipped or not. */
const textMediaStickyModuleSchema = z.object({
  type: z.literal('textMediaSticky'),
  key: z.string(),
  ...sectionSettings,
  heading: text,
  text: richTextSchema,
  button: moduleButtonSchema.nullable(),
  media: mediaSchema.nullable(),
  size: z.enum(['small', 'big']),
  flip: z.boolean(),
})
export type TextMediaStickyModule = z.infer<typeof textMediaStickyModuleSchema>

/** TextBlock (W80): a heading, text and an optional button (W95: light or dark), at the left, the centre or the right. */
const textBlockModuleSchema = z.object({
  type: z.literal('textBlock'),
  key: z.string(),
  ...sectionSettings,
  heading: text,
  text: richTextSchema,
  button: moduleButtonSchema.nullable(),
  align: z.enum(['left', 'center', 'right']),
  buttonStyle: z.enum(['primary', 'secondary']),
})
export type TextBlockModule = z.infer<typeof textBlockModuleSchema>

/** TextList (W119): text with an optional button, and a list of lines; `orientation` is where the text stands. */
const textListModuleSchema = z.object({
  type: z.literal('textList'),
  key: z.string(),
  ...sectionSettings,
  text: richTextSchema,
  button: moduleButtonSchema.nullable(),
  list: z.array(z.string()),
  orientation: z.enum(['left', 'right', 'center']),
})
export type TextListModule = z.infer<typeof textListModuleSchema>

/** SectionSpacer (W80): empty space; it has only what every module has. */
const sectionSpacerModuleSchema = z.object({ type: z.literal('sectionSpacer'), key: z.string(), ...sectionSettings })

/** ContactForm (W102): the form and, from Site settings, the club's email, phone and address; it has only what every module has. */
const contactFormModuleSchema = z.object({ type: z.literal('contactForm'), key: z.string(), ...sectionSettings })

/**
 * Memberships (W81): the Membership cards under the Monthly / Yearly switch. An editor gives it a heading (for
 * screen readers: Figma draws none) and the note under the cards; the cards are documents of their own.
 */
const membershipsModuleSchema = z.object({ type: z.literal('memberships'), key: z.string(), ...sectionSettings, heading: text, note: richTextSchema })
export type MembershipsModule = z.infer<typeof membershipsModuleSchema>

/** SessionPasses (W81): the Session Pass cards. An editor gives it only a heading (for screen readers). */
const sessionPassesModuleSchema = z.object({ type: z.literal('sessionPasses'), key: z.string(), ...sectionSettings, heading: text })
export type SessionPassesModule = z.infer<typeof sessionPassesModuleSchema>

/** GalleryScroll (W95, WQ271): its pictures and videos in order, each with its own note; one with no file is left out. */
const galleryScrollModuleSchema = z.object({
  type: z.literal('galleryScroll'),
  key: z.string(),
  ...sectionSettings,
  items: z.array(z.object({ key: z.string(), note: text, media: mediaSchema })),
})
export type GalleryScrollModule = z.infer<typeof galleryScrollModuleSchema>

/** TextMediaSmoothie (W95, WQ270): a smoothie's name, text and ingredients beside a picture or video; flipped or not. */
const textMediaSmoothieModuleSchema = z.object({
  type: z.literal('textMediaSmoothie'),
  key: z.string(),
  ...sectionSettings,
  name: text,
  text: richTextSchema,
  ingredients: text,
  media: mediaSchema.nullable(),
  flip: z.boolean(),
})
export type TextMediaSmoothieModule = z.infer<typeof textMediaSmoothieModuleSchema>

/** ArticleHeader (W95): `date` is a day ("2026-10-25"). On a blog post what is empty is the post's own (lib/modules/article.ts). */
const articleHeaderModuleSchema = z.object({
  type: z.literal('articleHeader'),
  key: z.string(),
  ...sectionSettings,
  title: text,
  intro: richTextSchema,
  category: text,
  date: text,
})
export type ArticleHeaderModule = z.infer<typeof articleHeaderModuleSchema>

/** ArticleCopy (W95): the written part of an article, its texts in order, each with or without a sub-heading. */
const articleCopyModuleSchema = z.object({
  type: z.literal('articleCopy'),
  key: z.string(),
  ...sectionSettings,
  texts: z.array(z.object({ key: z.string(), heading: text, text: richTextSchema, align: z.enum(['left', 'center']) })),
})
export type ArticleCopyModule = z.infer<typeof articleCopyModuleSchema>

/** ArticleImage (W95): one picture or video, at the right or (flipped) the left. */
const articleImageModuleSchema = z.object({ type: z.literal('articleImage'), key: z.string(), ...sectionSettings, media: mediaSchema.nullable(), flip: z.boolean() })
export type ArticleImageModule = z.infer<typeof articleImageModuleSchema>

/** ArticleImagePair (W95): a large picture or video, and a small one that sticks beside it (null without one). */
const articleImagePairModuleSchema = z.object({
  type: z.literal('articleImagePair'),
  key: z.string(),
  ...sectionSettings,
  largeMedia: mediaSchema.nullable(),
  smallMedia: mediaSchema.nullable(),
  flip: z.boolean(),
})
export type ArticleImagePairModule = z.infer<typeof articleImagePairModuleSchema>

/** W117 (WQ404): the published blog post an editor chose for a half of an ArticleImageSplit. */
const splitPostSchema = z.object({ id: z.string(), title: text, slug: z.string(), media: mediaSchema.nullable() })
export type SplitPost = z.infer<typeof splitPostSchema>

/** One half of an ArticleImageSplit (W95): its picture or video, and the words drawn over it, if any; or a blog post (W117). */
const splitSideSchema = z.object({ post: splitPostSchema.nullable(), media: mediaSchema.nullable(), heading: text, text, button: moduleButtonSchema.nullable() })
export type SplitSide = z.infer<typeof splitSideSchema>

/** ArticleImageSplit (W95): two pictures or videos side by side; `padding` is Figma's Padding=yes. */
const articleImageSplitModuleSchema = z.object({
  type: z.literal('articleImageSplit'),
  key: z.string(),
  ...sectionSettings,
  left: splitSideSchema.nullable(),
  right: splitSideSchema.nullable(),
  padding: z.boolean(),
})
export type ArticleImageSplitModule = z.infer<typeof articleImageSplitModuleSchema>

/** Facilities (W98, WQ291): its rows in order, each with a title, text and its own picture or video. */
const facilitiesModuleSchema = z.object({
  type: z.literal('facilities'),
  key: z.string(),
  ...sectionSettings,
  rows: z.array(z.object({ key: z.string(), title: text, text: richTextSchema, media: mediaSchema.nullable() })),
})
export type FacilitiesModule = z.infer<typeof facilitiesModuleSchema>

/** AddOnFeature (W98, WQ292): a label, and Add-ons in order, each with its name and its first picture. `suffix`: a word after each name. */
const addOnFeatureModuleSchema = z.object({
  type: z.literal('addOnFeature'),
  key: z.string(),
  ...sectionSettings,
  heading: text,
  suffix: text,
  items: z.array(z.object({ key: z.string(), name: z.string(), picture: pictureSchema.nullable() })),
})
export type AddOnFeatureModule = z.infer<typeof addOnFeatureModuleSchema>

/** BackgroundScroll (W98, WQ293): a background across the window with a line on it, and the pictures that pass over it. */
const backgroundScrollModuleSchema = z.object({
  type: z.literal('backgroundScroll'),
  key: z.string(),
  ...sectionSettings,
  background: mediaSchema.nullable(),
  line: text,
  pictures: z.array(z.object({ key: z.string(), media: mediaSchema })),
})
export type BackgroundScrollModule = z.infer<typeof backgroundScrollModuleSchema>

/** FeatureGallery (W100, WQ302): a small heading, its cards in order, each with its name and perhaps where it goes, and a button. */
const featureGalleryModuleSchema = z.object({
  type: z.literal('featureGallery'),
  key: z.string(),
  ...sectionSettings,
  heading: text,
  cards: z.array(z.object({ key: z.string(), name: text, media: mediaSchema, link: linkSchema.nullable() })),
  button: moduleButtonSchema.nullable(),
})
export type FeatureGalleryModule = z.infer<typeof featureGalleryModuleSchema>

/** MembershipFeature (W116, WQ391): a heading for screen readers, and the picture or video behind the cards; the cards are documents of their own. */
const membershipFeatureModuleSchema = z.object({ type: z.literal('membershipFeature'), key: z.string(), ...sectionSettings, heading: text, background: mediaSchema.nullable() })
export type MembershipFeatureModule = z.infer<typeof membershipFeatureModuleSchema>

/** UpSellRow as a page module (W116): its heading, its button, and the Sanity ids of the products an editor picked, in order (none: the newest). */
const upSellRowModuleSchema = z.object({
  type: z.literal('upSellRow'),
  key: z.string(),
  ...sectionSettings,
  heading: text,
  button: moduleButtonSchema.nullable(),
  productIds: z.array(z.string()),
})
export type UpSellRowModule = z.infer<typeof upSellRowModuleSchema>

/** Address (W116, WQ393): the opening hours, the address and the map; an editor gives it only a heading (for screen readers). */
const addressModuleSchema = z.object({ type: z.literal('address'), key: z.string(), ...sectionSettings, heading: text })
export type AddressModule = z.infer<typeof addressModuleSchema>

/** One module of a page. Each kind of module is one more member here. */
export const moduleSchema = z.discriminatedUnion('type', [
  heroMediaModuleSchema,
  upcomingEventsModuleSchema,
  pageHeaderModuleSchema,
  galleryCarouselModuleSchema,
  accordionListModuleSchema,
  textMediaStickyModuleSchema,
  textBlockModuleSchema,
  sectionSpacerModuleSchema,
  membershipsModuleSchema,
  sessionPassesModuleSchema,
  galleryScrollModuleSchema,
  textMediaSmoothieModuleSchema,
  articleHeaderModuleSchema,
  articleCopyModuleSchema,
  articleImageModuleSchema,
  articleImagePairModuleSchema,
  articleImageSplitModuleSchema,
  facilitiesModuleSchema,
  addOnFeatureModuleSchema,
  backgroundScrollModuleSchema,
  featureGalleryModuleSchema,
  contactFormModuleSchema,
  membershipFeatureModuleSchema,
  upSellRowModuleSchema,
  addressModuleSchema,
  textListModuleSchema,
])
export type PageModule = z.infer<typeof moduleSchema>

export const contentPageSchema = z.object({
  id: z.string(),
  title: z.string(),
  slug: z.string(),
  isHome: z.boolean(),
  thumbnail: mediaSchema.nullable(),
  /** W95b (WQ273): the whole page's colour, header and footer included (lib/modules/page-colour.ts). */
  colour: z.enum(['light', 'mud']),
  modules: z.array(moduleSchema),
  seo: seoSchema.nullable(),
})
export type ContentPage = z.infer<typeof contentPageSchema>

/** W90c2 (WQ157): one section of an info page: its heading (without its number) and what opens beneath it. */
export const infoSectionSchema = z.object({ key: z.string(), heading: z.string(), body: sectionTextSchema })
export type InfoSection = z.infer<typeof infoSectionSchema>

/**
 * An info page. W90c2 (WQ157): the parts Figma draws, each of which may be empty: `subHeading`, `lastUpdated` (a day,
 * "2026-10-20": on the Health & Safety page also the waiver's version), `intro`, `sections` and `closing`; `body` is
 * the page's plain text (paragraphs, bullets and headings with no numbers), for words that are in no section. W116
 * (WQ373): `button`, the page's one button, drawn under the intro (Manage Cookies: "Change cookie settings").
 */
export const infoPageSchema = z.object({
  id: z.string(),
  title: z.string(),
  slug: z.string(),
  thumbnail: mediaSchema.nullable(),
  subHeading: text,
  lastUpdated: text,
  intro: richTextSchema,
  button: moduleButtonSchema.nullable(),
  body: sectionTextSchema,
  sections: z.array(infoSectionSchema),
  closing: richTextSchema,
  seo: seoSchema.nullable(),
})
export type InfoPage = z.infer<typeof infoPageSchema>

/** The left menu of the info pages, in order. */
export const infoMenuSchema = z.array(infoPageLinkSchema)
export type InfoMenu = z.infer<typeof infoMenuSchema>

/**
 * A product category (W72a; WQ7), as a product or the gift card carries it. `id` is what the Worker's product row
 * holds as its `category`; `order` is its place in the shop's filter, lowest first.
 */
export const categorySchema = z.object({ id: z.string(), title: z.string(), slug: text, order: z.number().nullable() })
export type Category = z.infer<typeof categorySchema>

/** `gallery`: pictures and videos in order (WQ15); the card's picture is its first picture. */
const productCardSchema = z.object({
  id: z.string(),
  name: z.string(),
  colourName: text,
  slug: z.string(),
  category: categorySchema.nullable(),
  family: text,
  newInUntil: text,
  gallery: z.array(mediaSchema),
})
export type ProductCard = z.infer<typeof productCardSchema>

/** The products the Shop lists. `orderRank` (W124, WQ430): its place in the order an editor dragged them into; null with none. */
export const productCardsSchema = z.array(productCardSchema.extend({ orderRank: text }))

const sizeGuideSchema = z.object({
  title: z.string(),
  columns: z.array(z.string()),
  rows: z.array(z.array(z.string())),
  notes: richTextSchema,
})
export type SizeGuide = z.infer<typeof sizeGuideSchema>

/** `colours`: the other products of its family. `similarIds`: the editor's picks, which may be none. */
export const productSchema = productCardSchema.extend({
  description: richTextSchema,
  info: z.object({ composition: text, madeIn: text, careInstructions: text }).nullable(),
  colours: z.array(z.object({ id: z.string(), name: z.string(), colourName: text, slug: z.string(), gallery: z.array(mediaSchema) })),
  sizeGuide: sizeGuideSchema.nullable(),
  similarIds: z.array(z.string()),
  seo: seoSchema.nullable(),
})
export type Product = z.infer<typeof productSchema>

/**
 * `lines` (W90c6, WQ169): the lines under the buy button as an editor typed them, each null when left empty (the site
 * then shows its own words: lib/shop/product.ts).
 */
export const shopSettingsSchema = z.object({
  title: z.string(),
  intro: text,
  lines: z.object({ both: text, deliveryOnly: text, collectionOnly: text, digitalGiftCard: text }),
  seo: seoSchema.nullable(),
})
export type ShopSettings = z.infer<typeof shopSettingsSchema>

const eventCardSchema = z.object({ id: z.string(), name: z.string(), slug: z.string(), gallery: z.array(mediaSchema) })
export type EventCard = z.infer<typeof eventCardSchema>

export const eventCardsSchema = z.array(eventCardSchema)

export const eventSchema = eventCardSchema.extend({ description: richTextSchema, extraWaiver: text, seo: seoSchema.nullable() })
export type Event = z.infer<typeof eventSchema>

/** `title`, `intro` and `seo` (W95) are the events list's (/events); the title is null on a document saved before it had one. */
export const eventsSettingsSchema = z.object({ title: text, intro: text, termsSummary: richTextSchema, seo: seoSchema.nullable() })
export type EventsSettings = z.infer<typeof eventsSettingsSchema>

/** W95 (WQ272): a post of the blog as its card shows it. `media` is its featured picture or video. */
const blogPostCardSchema = z.object({
  id: z.string(),
  title: z.string(),
  slug: z.string(),
  publishedAt: z.string(),
  excerpt: text,
  category: categorySchema.nullable(),
  media: mediaSchema.nullable(),
})
export type BlogPostCard = z.infer<typeof blogPostCardSchema>

export const blogPostsSchema = z.array(blogPostCardSchema)

/** A post at /blog/[slug]: its card, when it last changed (W132), and its modules as a content page's. */
export const blogPostSchema = blogPostCardSchema.extend({ updatedAt: z.string(), modules: z.array(moduleSchema), seo: seoSchema.nullable() })
export type BlogPost = z.infer<typeof blogPostSchema>

export const blogSettingsSchema = z.object({ title: text, intro: text, seo: seoSchema.nullable() })
export type BlogSettings = z.infer<typeof blogSettingsSchema>

/**
 * A page found by a module it holds: its slug, whether it is the page Site settings picks as home, and the Section ID an
 * editor gave that module (null with none: it then has its own default id).
 */
const modulePageSchema = z.object({ slug: z.string(), isHome: z.boolean(), sectionId: text })

/** W92b: the page that holds the Session Passes cards (the account's "Buy a pass"). */
export const passesPageSchema = modulePageSchema
export type PassesPage = z.infer<typeof passesPageSchema>

/** W92c: the page that holds the Membership cards (the account's "Rejoin"). */
export const membershipsPageSchema = modulePageSchema
export type MembershipsPage = z.infer<typeof membershipsPageSchema>

/**
 * `terms` still holds its {validity} placeholder: the page fills it from the staff app's expiry setting. The two
 * galleries are the Physical and the Digital card's (WQ19).
 */
export const giftCardSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: categorySchema.nullable(),
  physicalGallery: z.array(mediaSchema),
  digitalGallery: z.array(mediaSchema),
  description: richTextSchema,
  terms: richTextSchema,
  seo: seoSchema.nullable(),
})
export type GiftCard = z.infer<typeof giftCardSchema>

/** W77: each add-on's first picture, by the add-on's document id; null when it has none (its card's picture area stays empty). */
export const addonsSchema = z.array(z.object({ id: z.string(), picture: pictureSchema.nullable() }))
export type AddonPictures = z.infer<typeof addonsSchema>

/**
 * W90d4 (WQ183): each session type's, and each session pass type's, first picture, by the document's id; null when it
 * has none (the line's picture box stays plain). The two reads answer the same shape.
 */
export const firstPicturesSchema = z.array(z.object({ id: z.string(), picture: pictureSchema.nullable() }))
export type FirstPictures = z.infer<typeof firstPicturesSchema>

/** W81 (WQ86): one benefit of a Membership card, and the billing it is listed under. */
const cardBenefitSchema = z.object({ key: z.string(), text: z.string(), showFor: z.enum(['both', 'monthly', 'yearly']) })

/**
 * W81 (WQ84): the Membership cards in their order. `corePlan` and `allAccessPlan` are the plans' document ids, null
 * with none chosen or one that isn't published: the Worker says which are on sale and what they cost.
 */
export const membershipCardsSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    line: text,
    corePlan: text,
    allAccessPlan: text,
    benefits: z.array(cardBenefitSchema),
    herdBenefits: z.array(cardBenefitSchema),
  }),
)
export type MembershipCard = z.infer<typeof membershipCardsSchema>[number]

/**
 * W81 (WQ84): the Session Pass cards in their order, each with its two passes' document ids (null as a plan's).
 * W141 (WQ521): and its benefits, as a Membership card's.
 */
export const sessionPassCardsSchema = z.array(z.object({ id: z.string(), name: z.string(), line: text, corePass: text, allAccessPass: text, benefits: z.array(cardBenefitSchema) }))
export type SessionPassCard = z.infer<typeof sessionPassCardsSchema>[number]

/** W111: a document as sitemap.xml asks about it: its address, if it has one, and when it last changed. */
export const sitemapSchema = z.array(
  z.object({
    id: z.string(),
    type: z.enum(['contentPage', 'infoPage', 'product', 'giftCardType', 'shopSettings', 'event', 'eventsSettings', 'blogPost', 'blogSettings']),
    slug: z.string().nullable(),
    isHome: z.boolean(),
    updatedAt: z.string(),
  }),
)
export type SitemapDocument = z.infer<typeof sitemapSchema>[number]

/** Where an old slug's document is now (W72a): its current slug, and whether it is the page Site settings picks as home. */
export const movedSlugSchema = z.object({ slug: z.string(), isHome: z.boolean() })
export type MovedSlug = z.infer<typeof movedSlugSchema>
