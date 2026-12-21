// The site's GROQ queries (W72), one per read. Each asks only for fields the Studio's schemas have
// (studio/schemaTypes), in the shapes of ./schemas.ts. They read published documents only (./read.ts).

/** The documents with no draft's id: the published perspective already leaves drafts out, and this says so in the query. */
export const PUBLISHED = '!(_id in path("drafts.**"))'

const IS_HOME = '_id == *[_id == "siteSettings"][0].homePage._ref'

/** An image's fields. An image with no file answers null, through `pictureAt`. */
const PICTURE = `{
  "ref": asset._ref,
  "width": asset->metadata.dimensions.width,
  "height": asset->metadata.dimensions.height,
  "alt": select(decorative == true => "", coalesce(alt, "")),
  "crop": crop{top, bottom, left, right},
  "hotspot": hotspot{x, y, width, height}
}`

/** W89f2: exported for the Worker's email pictures (server/rules/email/pictures.ts), which read them as the site does. */
export const pictureAt = (field: string): string => `select(defined(${field}.asset._ref) => ${field}${PICTURE}, null)`

/**
 * A video's poster (WQ42): a plain image with a hotspot. It has no alt text of its own, so its `alt` is always ""
 * here, whatever an older document still holds under it: the video's description describes the film and its posters.
 */
const POSTER = `{
  "ref": asset._ref,
  "width": asset->metadata.dimensions.width,
  "height": asset->metadata.dimensions.height,
  "alt": "",
  "crop": crop{top, bottom, left, right},
  "hotspot": hotspot{x, y, width, height}
}`

/**
 * A picture or a video. W73b: `hasSound` is the editor's "Has Sound" switch, off unless it was switched on.
 * WQ35: a video is one film with a file for desktops and, when an editor adds them, a file and a poster for phones
 * (`mobileUrl`, `mobilePoster`: each null without one); its description, captions and sound are shared by both.
 */
const MEDIA = `select(
  kind == "video" && defined(video.asset._ref) && defined(poster.asset._ref) => {
    "kind": "video",
    "url": video.asset->url,
    "mobileUrl": mobileVideo.asset->url,
    "poster": poster${POSTER},
    "mobilePoster": select(defined(mobilePoster.asset._ref) => mobilePoster${POSTER}, null),
    "description": coalesce(videoDescription, ""),
    "captionsUrl": captions.asset->url,
    "hasSound": coalesce(hasSound, false)
  },
  kind != "video" && defined(image.asset._ref) => {"kind": "image", "image": image${PICTURE}},
  null
)`

/** A gallery (W72a; WQ15): its pictures and videos in order. An item with no file is left out. */
export const galleryAt = (field: string): string => `coalesce(${field}[]{"item": ${MEDIA}}[defined(item)].item, [])`

/**
 * W82 (WQ90): a content page's or an info page's thumbnail, the media block: a picture, or a video with its poster
 * (null with no file). The shape saved before W82, a plain picture, is no longer read (W83: no document holds it).
 */
const thumbnailAt = (field: string): string => `select(
  defined(${field}) => ${field}{"item": ${MEDIA}}.item,
  null
)`

/** A product's (or the gift card's) category (W72a; WQ7): null when it has none, or its category isn't published. */
const CATEGORY = `"category": category->{"id": _id, title, "slug": slug.current, order}`

/**
 * Where a link goes. W102: `subject` is there only on a link to the Contact page with a Contact Form Subject picked, so one
 * picked before the link was moved to another page is left behind (the id is lib/contact/subjects.ts CONTACT_PAGE_ID:
 * this file imports nothing). W132: `bookView` is there only on a link to the booking panel that opens its Private view.
 */
const LINK = `{
  destination,
  "document": select(
    destination == "page" => page->{"type": _type, "slug": slug.current, "isHome": ${IS_HOME}, "thumbnail": ${thumbnailAt('thumbnail')}},
    destination == "event" => event->{"type": _type, "slug": slug.current, "isHome": false, "thumbnail": null},
    destination == "blogPost" => blogPost->{"type": _type, "slug": slug.current, "isHome": false, "thumbnail": null},
    null
  ),
  "url": select(destination == "external" => url, null),
  "sectionId": select(destination == "section" => sectionId, null),
  destination == "page" && page._ref == "page-contact" && defined(contactSubject) => {"subject": contactSubject},
  destination == "book" && bookView == "private" => {"bookView": bookView}
}`

/** A block of rich text; `style` is how its own style is read. */
const richTextBlock = (style: string): string => `{
  _type, _key, "style": ${style}, "listItem": listItem, "level": level,
  "children": coalesce(children[]{_type, _key, text, "marks": coalesce(marks, [])}, []),
  "markDefs": coalesce(markDefs[_type == "link" && defined(destination)]{_key, _type, "link": @${LINK}}, [])
}`

const RICH_TEXT = richTextBlock('coalesce(style, "normal")')

const richTextAt = (field: string): string => `coalesce(${field}[]${RICH_TEXT}, [])`

/**
 * W90c2 (WQ157): the text of an info page's section: the one rich text, whose blocks may also be sub-headings (the
 * Studio's `h3` style, studio/schemaTypes/objects/infoSection.ts; W90c10, WQ173: `h4`, one with no number). Any other
 * style is a paragraph.
 */
const SECTION_TEXT = richTextBlock('select(style in ["h3", "h4"] => style, "normal")')

const seoAt = (field: string): string => `select(defined(${field}) => ${field}{title, description, "shareImage": ${pictureAt('shareImage')}}, null)`

const INFO_PAGE_LINK = '{title, "slug": slug.current}'

export const SITE_SETTINGS_QUERY = `*[_id == "siteSettings"][0]{
  siteName,
  "defaultSeo": ${seoAt('defaultSeo')},
  "termsPage": termsPage->${INFO_PAGE_LINK},
  "privacyPage": privacyPage->${INFO_PAGE_LINK},
  "shippingReturnsPage": shippingReturnsPage->${INFO_PAGE_LINK},
  "address": address{line1, line2, town, county, postcode},
  email,
  phone,
  mapsLink,
  "openingHours": coalesce(openingHours[]{"days": coalesce(days, []), opens, closes}, []),
  "socialLinks": socialLinks{tiktok, instagram, facebook},
  newsletterHeading,
  newsletterText,
  copyrightName,
  "keepHeader": coalesce(keepHeader, false),
  "cookieBannerColour": select(cookieBannerColour in ["light", "dark", "fjord", "mud"] => cookieBannerColour, "fjord")
}`

const NAV_LINKS = `{"key": _key, label, "link": link${LINK}}`

/**
 * W84 (WQ92): a menu link with the thumbnail of the shop or of the gift card, which are not pages: a link to the
 * shop has Shop Settings' Thumbnail, a link to the gift card the gift card's Menu Thumbnail (the gift card the site
 * shows: the first made, as GIFT_CARD_QUERY). W95b: a link to the events list has Events Settings' Thumbnail, one to
 * the blog Blog Settings'. Null for any other link: a page's thumbnail is its document's (LINK).
 */
const MENU_LINKS = `{"key": _key, label, "link": link${LINK}, "thumbnail": select(
  link.destination == "shop" => *[_id == "shopSettings"][0]{"thumbnail": ${thumbnailAt('thumbnail')}}.thumbnail,
  link.destination == "giftCard" => (*[_type == "giftCardType" && ${PUBLISHED}] | order(_createdAt asc))[0]{"thumbnail": ${thumbnailAt('menuThumbnail')}}.thumbnail,
  link.destination == "events" => *[_id == "eventsSettings"][0]{"thumbnail": ${thumbnailAt('thumbnail')}}.thumbnail,
  link.destination == "blog" => *[_id == "blogSettings"][0]{"thumbnail": ${thumbnailAt('thumbnail')}}.thumbnail,
  null
)}`

/** W73: `footerGroups` are the footer's columns, left to right, each a list of links an editor fills (Wayne, 24 Nov). */
export const NAVIGATION_QUERY = `*[_id == "navigation"][0]{
  "menuLinks": coalesce(menuLinks[defined(link.destination)]${MENU_LINKS}, []),
  "footerGroups": coalesce(footerGroups[]{"key": _key, "links": coalesce(links[defined(link.destination)]${NAV_LINKS}, [])}, [])
}`

/** W80: a module's button (PageHeader's, TextMediaSticky's, TextBlock's): null without both its words and its link. */
const MODULE_BUTTON = `{text, "link": link${LINK}}`

const moduleButtonAt = (field: string): string => `select(defined(${field}.text) && defined(${field}.link.destination) => ${field}${MODULE_BUTTON}, null)`

/** A module's picture or video (null with none, or one with no file). */
const mediaAt = (field: string): string => `select(defined(${field}) => ${field}{"item": ${MEDIA}}.item, null)`

/**
 * W117 (WQ404): the blog post an editor chose for a half: its title, address and featured picture or video. Null with
 * none, and for one that is not published (a draft only), deleted, or has no address.
 */
const SPLIT_POST = `select(defined(post->slug.current) => post->{"id": _id, title, "slug": slug.current, "media": ${mediaAt('featuredImage')}}, null)`

/** W95: one half of an ArticleImageSplit: its picture or video and the words of its message, each null without one. */
const splitSideAt = (field: string): string =>
  `select(defined(${field}) => ${field}{"post": ${SPLIT_POST}, "media": ${mediaAt('media')}, heading, text, "button": ${moduleButtonAt('button')}}, null)`

/** The kinds of module the site draws. */
const MODULE_TYPES =
  '["heroMedia", "upcomingEvents", "pageHeader", "galleryCarousel", "accordionList", "textMediaSticky", "textBlock", "sectionSpacer", "memberships", "sessionPasses", "galleryScroll", "textMediaSmoothie", "articleHeader", "articleCopy", "articleImage", "articleImagePair", "articleImageSplit", "facilities", "addOnFeature", "backgroundScroll", "featureGallery", "contactForm", "membershipFeature", "upSellRow", "address", "textList"]'

/**
 * W119 (WQ408): a TextBlock an editor gave a list, before the list moved to a module of its own. The site reads it as that
 * module, so The Experience keeps its list until its block is replaced in Sanity. Once it has been, no document holds one:
 * take this out, and read `_type` and the two modules' own types below.
 */
const LISTED_TEXT_BLOCK = '_type == "textBlock" && defined(list[0])'

/**
 * W73b: a page's modules, top to bottom, each with the fields of its own kind. A kind the site doesn't know is left
 * out. HeroMedia is one of them (Wayne, 24 Nov), no longer a field of the page: its picture or video (null until an
 * editor adds one) and its button, which is there only when it is switched on and has words. A button with no link
 * opens the booking panel.
 *
 * W79 (WQ79): the module's Sanity type was `hero` until W79 and is `heroMedia` now; W83 dropped the old name (no
 * document holds it).
 *
 * W80: the content modules (PageHeader, GalleryCarousel, AccordionList, TextMediaSticky, TextBlock, SectionSpacer),
 * and on every module its section's theme (WQ81: null is Light, the page's own; any word but the four is null) and
 * its Section ID (WQ83: null with none). A module's button is there only with both its words and its link; a
 * question only with its words; a gallery's item only with its file. A choice an editor has not made is its default.
 *
 * W81: the Memberships and Session Passes modules. An editor gives each its heading, and Memberships the note under
 * its cards; the cards themselves are the Membership and Session Pass documents (the two queries after the pages').
 *
 * W95 (WQ268-WQ272): GalleryScroll, TextMediaSmoothie and the article modules, which a content page and a blog post can
 * both hold, and PageHeader's large image with its small one (`largeMedia`, `smallMedia`: each null without one). A
 * GalleryScroll item is there only with its file, and its note is read with it, so the two can't come apart.
 *
 * W98 (WQ291-WQ294): Facilities (its rows, each with its own media), AddOnFeature and BackgroundScroll.
 * AddOnFeature's items are Add-on documents: each one's name and its first image, the picture the rest of the site
 * shows for it (ADDONS_QUERY); one that isn't published is left out.
 *
 * W100 (WQ302): FeatureGallery's cards: one is there only with its file; its link is null with none chosen.
 *
 * W116 (WQ391, WQ393): MembershipFeature (its heading and the picture behind its cards; the cards are the Membership
 * documents), UpSellRow as a page module (its heading, its "Shop all" button, and the ids of the products an editor
 * picked, in order: one that isn't published is left out, and with none the site lists the newest) and Address (its
 * heading; its words are Site settings').
 *
 * W119 (WQ408): TextList: its text, button and lines, and where the text stands (left for none chosen).
 */
const MODULES = `coalesce(modules[_type in ${MODULE_TYPES}]{
  "type": select(${LISTED_TEXT_BLOCK} => "textList", _type),
  "key": _key,
  "theme": select(theme in ["light", "dark", "fjord", "mud"] => theme, null),
  "sectionId": sectionId,
  _type == "pageHeader" => {
    title,
    "intro": ${richTextAt('intro')},
    "layout": select(layout == "stacked" => "stacked", "split"),
    "buttons": coalesce(buttons[defined(text) && defined(link.destination)]{"key": _key, text, "link": link${LINK}}, []),
    "largeMedia": ${mediaAt('largeMedia')},
    "smallMedia": ${mediaAt('smallMedia')}
  },
  _type == "galleryCarousel" => {
    "items": coalesce(items[]{"key": _key, "media": ${MEDIA}}[defined(media)], [])
  },
  _type == "accordionList" => {
    heading,
    "padding": coalesce(padding, true),
    "items": coalesce(items[defined(question)]{"key": _key, question, "answer": ${richTextAt('answer')}}, [])
  },
  _type == "textMediaSticky" => {
    heading,
    "text": ${richTextAt('text')},
    "button": ${moduleButtonAt('button')},
    "media": select(defined(media) => media{"item": ${MEDIA}}.item, null),
    "size": select(size == "big" => "big", "small"),
    "flip": coalesce(flip, false)
  },
  _type == "textBlock" && !(${LISTED_TEXT_BLOCK}) => {
    heading,
    "text": ${richTextAt('text')},
    "button": ${moduleButtonAt('button')},
    "align": select(alignment in ["center", "right"] => alignment, "left"),
    "buttonStyle": select(buttonStyle == "primary" => "primary", "secondary")
  },
  _type == "textList" || (${LISTED_TEXT_BLOCK}) => {
    "text": ${richTextAt('text')},
    "button": ${moduleButtonAt('button')},
    "list": coalesce(list[defined(@)], []),
    "orientation": select(orientation in ["right", "center"] => orientation, "left")
  },
  _type == "heroMedia" => {
    "media": select(defined(media) => media{"item": ${MEDIA}}.item, null),
    "button": select(
      showButton == true && defined(buttonText) => {
        "text": buttonText,
        "link": select(defined(buttonLink.destination) => buttonLink${LINK}, null)
      },
      null
    )
  },
  _type == "upcomingEvents" => {heading},
  _type == "memberships" => {heading, "note": ${richTextAt('note')}},
  _type == "sessionPasses" => {heading},
  _type == "galleryScroll" => {
    "items": coalesce(items[]{"key": _key, note, "media": ${mediaAt('media')}}[defined(media)], [])
  },
  _type == "textMediaSmoothie" => {
    name,
    "text": ${richTextAt('text')},
    ingredients,
    "media": ${mediaAt('media')},
    "flip": coalesce(flip, false)
  },
  _type == "articleHeader" => {title, "intro": ${richTextAt('intro')}, category, date},
  _type == "articleCopy" => {
    "texts": coalesce(texts[]{"key": _key, heading, "text": ${richTextAt('text')}, "align": select(alignment == "center" => "center", "left")}, [])
  },
  _type == "articleImage" => {"media": ${mediaAt('media')}, "flip": coalesce(flip, false)},
  _type == "articleImagePair" => {
    "largeMedia": ${mediaAt('largeMedia')},
    "smallMedia": ${mediaAt('smallMedia')},
    "flip": coalesce(flip, false)
  },
  _type == "articleImageSplit" => {
    "left": ${splitSideAt('left')},
    "right": ${splitSideAt('right')},
    "padding": coalesce(padding, false)
  },
  _type == "facilities" => {
    "rows": coalesce(rows[]{"key": _key, title, "text": ${richTextAt('text')}, "media": ${mediaAt('media')}}, [])
  },
  _type == "addOnFeature" => {
    heading,
    suffix,
    "items": coalesce(addons[defined(@->name)]{"key": _key, ...@->{name, "picture": ${pictureAt('images[0]')}}}, [])
  },
  _type == "backgroundScroll" => {
    "background": ${mediaAt('background')},
    line,
    "pictures": coalesce(pictures[]{"key": _key, "media": ${MEDIA}}[defined(media)], [])
  },
  _type == "featureGallery" => {
    heading,
    "cards": coalesce(cards[]{"key": _key, name, "media": ${mediaAt('media')}, "link": select(defined(link.destination) => link${LINK}, null)}[defined(media)], []),
    "button": ${moduleButtonAt('button')}
  },
  _type == "membershipFeature" => {heading, "background": ${mediaAt('background')}},
  _type == "upSellRow" => {
    heading,
    "button": ${moduleButtonAt('button')},
    "productIds": coalesce(products[defined(@->_id)]._ref, [])
  },
  _type == "address" => {heading}
}, [])`

/** W95b (WQ273): `colour` is the page's own (Page Colour): Mud, or Light for Light and for none chosen. */
const CONTENT_PAGE = `{
  "id": _id,
  title,
  "slug": slug.current,
  "isHome": ${IS_HOME},
  "thumbnail": ${thumbnailAt('thumbnail')},
  "colour": select(pageColour == "mud" => "mud", "light"),
  "modules": ${MODULES},
  "seo": ${seoAt('seo')}
}`

/** The page Site settings picks as the home page: what `/` shows. */
export const HOME_PAGE_QUERY = `*[_type == "contentPage" && ${PUBLISHED} && ${IS_HOME}][0]${CONTENT_PAGE}`

/** The page at /[slug] ($slug). */
export const CONTENT_PAGE_QUERY = `*[_type == "contentPage" && ${PUBLISHED} && slug.current == $slug][0]${CONTENT_PAGE}`

/** W81 (WQ86): a card's benefits, each with the billing it shows for: any word but the two is both. One with no words is left out. */
const benefitsAt = (field: string): string => `coalesce(${field}[defined(text)]{"key": _key, text, "showFor": select(showFor in ["monthly", "yearly"] => showFor, "both")}, [])`

/** A card's place in its row: its Order, the lowest first; one with none comes after those with one, the first made first. */
const CARD_ORDER = 'order(coalesce(order, 1000000) asc, _createdAt asc)'

/**
 * W81 (WQ84): the Membership cards, in their order: each one's name, the line above it, its benefits, and its two
 * plans by their document ids (null with none chosen, or one that is not published). Which plans are on sale, and
 * every price, come from the Worker by those ids (lib/memberships/cards.ts).
 */
export const MEMBERSHIP_CARDS_QUERY = `*[_type == "membershipCard" && ${PUBLISHED} && defined(name)] | ${CARD_ORDER}{
  "id": _id, name, line,
  "corePlan": corePlan->_id,
  "allAccessPlan": allAccessPlan->_id,
  "benefits": ${benefitsAt('benefits')},
  "herdBenefits": ${benefitsAt('herdBenefits')}
}`

/**
 * W81 (WQ84): the Session Pass cards, in their order, each with its two passes by their document ids. W141 (WQ521):
 * and its benefits, read as a Membership card's (a pass has no billing, so the site lists them all).
 */
export const SESSION_PASS_CARDS_QUERY = `*[_type == "sessionPassCard" && ${PUBLISHED} && defined(name)] | ${CARD_ORDER}{
  "id": _id, name, line,
  "corePass": corePass->_id,
  "allAccessPass": allAccessPass->_id,
  "benefits": ${benefitsAt('benefits')}
}`

/**
 * The info page at /info/[slug] ($slug). W90c2 (WQ157): the parts Figma draws, each of which a page may leave empty:
 * its sub-heading, its Last updated date (a day, "2026-10-20"), its intro, its sections in order (one with no heading
 * is left out) and its closing text; `body` is the page's plain text, for a page (or the part of one) with no sections
 * that open and close (Lost & Found: headings with no numbers over their paragraphs and bullets). W116 (WQ373): its
 * button, under the intro (null with none, or one with no words or nowhere to go).
 *
 * The Health & Safety page is also the waiver (WQ156): a guest's waiver page (app/waiver/page.tsx) and the checkout's
 * popup draw this same read. Its `lastUpdated` is the version a guest's Sign sends (W89f) and the Worker refuses one
 * that is no longer the page's (server/rules/orders/waiver-version.ts reads the same field); so the date is the
 * words' own, of the one document in the one answer, never a second read's.
 */
export const INFO_PAGE_QUERY = `*[_type == "infoPage" && ${PUBLISHED} && slug.current == $slug][0]{
  "id": _id, title, "slug": slug.current, "thumbnail": ${thumbnailAt('thumbnail')},
  subHeading, lastUpdated,
  "intro": ${richTextAt('intro')},
  "button": ${moduleButtonAt('button')},
  "body": coalesce(body[]${SECTION_TEXT}, []),
  "sections": coalesce(sections[defined(heading)]{"key": _key, heading, "body": coalesce(body[]${SECTION_TEXT}, [])}, []),
  "closing": ${richTextAt('closing')},
  "seo": ${seoAt('seo')}
}`

export const INFO_MENU_QUERY =`*[_type == "infoPage" && ${PUBLISHED} && defined(slug.current)] | order(menuOrder asc, title asc)${INFO_PAGE_LINK}`

const PRODUCT_CARD = `"id": _id, name, colourName, "slug": slug.current, ${CATEGORY}, "family": family._ref, newInUntil, "gallery": ${galleryAt('gallery')}`

/**
 * Every product with an address, newest first. Which are on sale, their prices and stock come from the Worker. W124
 * (WQ430): `orderRank` is its place in the Studio's draggable list of products, for the shop's Featured order.
 */
export const PRODUCT_CARDS_QUERY = `*[_type == "product" && ${PUBLISHED} && defined(slug.current)] | order(_createdAt desc){${PRODUCT_CARD}, orderRank}`

/** The product at /shop/[slug] ($slug). */
export const PRODUCT_QUERY = `*[_type == "product" && ${PUBLISHED} && slug.current == $slug][0]{
  ${PRODUCT_CARD},
  "description": ${richTextAt('description')},
  "info": productInfo{composition, madeIn, careInstructions},
  "colours": select(
    defined(family._ref) => *[_type == "product" && ${PUBLISHED} && defined(slug.current) && family._ref == ^.family._ref && _id != ^._id]
      | order(colourName asc){"id": _id, name, colourName, "slug": slug.current, "gallery": ${galleryAt('gallery')}},
    []
  ),
  "sizeGuide": sizeGuide->{
    title,
    "columns": coalesce(columns, []),
    "rows": coalesce(rows[]{"cells": coalesce(cells, [])}.cells, []),
    "notes": ${richTextAt('notes')}
  },
  "similarIds": coalesce(similarProducts[defined(@->_id)]._ref, []),
  "seo": ${seoAt('seo')}
}`

export const SHOP_SETTINGS_QUERY = `*[_id == "shopSettings"][0]{
  title,
  intro,
  "lines": {"both": deliveryBothLine, "deliveryOnly": deliveryOnlyLine, "collectionOnly": collectionOnlyLine, "digitalGiftCard": digitalGiftCardLine},
  "seo": ${seoAt('seo')}
}`

const EVENT_CARD = `"id": _id, name, "slug": slug.current, "gallery": ${galleryAt('gallery')}`

/** Every event with an address. Their dates, prices and spaces, and which are on sale, come from the Worker. */
export const EVENT_CARDS_QUERY = `*[_type == "event" && ${PUBLISHED} && defined(slug.current)] | order(_createdAt desc){${EVENT_CARD}}`

/** The event at /events/[slug] ($slug). */
export const EVENT_QUERY = `*[_type == "event" && ${PUBLISHED} && slug.current == $slug][0]{
  ${EVENT_CARD}, "description": ${richTextAt('description')}, extraWaiver, "seo": ${seoAt('seo')}
}`

/** Events settings: the terms summary every event shows (WQ17), and the events list's own title, intro and SEO (W95). */
export const EVENTS_SETTINGS_QUERY = `*[_id == "eventsSettings"][0]{title, intro, "termsSummary": ${richTextAt('termsSummary')}, "seo": ${seoAt('seo')}}`

/** W95 (WQ272): a post of the blog as its card shows it. Its category is a document of its own, as a product's. */
const BLOG_POST_CARD = `"id": _id, title, "slug": slug.current, publishedAt, excerpt, ${CATEGORY}, "media": ${mediaAt('featuredImage')}`

/** Every post with an address, newest first. */
export const BLOG_POSTS_QUERY = `*[_type == "blogPost" && ${PUBLISHED} && defined(slug.current)] | order(publishedAt desc){${BLOG_POST_CARD}}`

/**
 * The post at /blog/[slug] ($slug), with its modules as a content page's are read. W132: `updatedAt`, when the document
 * last changed, is for search engines only (lib/seo/structured-data.ts).
 */
export const BLOG_POST_QUERY = `*[_type == "blogPost" && ${PUBLISHED} && slug.current == $slug][0]{
  ${BLOG_POST_CARD},
  "updatedAt": _updatedAt,
  "modules": ${MODULES},
  "seo": ${seoAt('seo')}
}`

export const BLOG_SETTINGS_QUERY = `*[_id == "blogSettings"][0]{title, intro, "seo": ${seoAt('seo')}}`

/**
 * W92b: the page that holds the Session Passes cards, which is where the account's "Buy a pass" goes
 * (/memberships-and-passes#passes: the slug is Sanity's, never typed into the site), found by the module it holds:
 * the first made, should two pages hold them, with the Section ID an editor gave its first SessionPasses module
 * (null with none: it is then `passes`, W81's).
 */
export const PASSES_PAGE_QUERY = `*[_type == "contentPage" && ${PUBLISHED} && defined(slug.current) && count(modules[_type == "sessionPasses"]) > 0]
  | order(_createdAt asc)[0]{"slug": slug.current, "isHome": ${IS_HOME}, "sectionId": modules[_type == "sessionPasses"][0].sectionId}`

/**
 * W92c: the page that holds the Membership cards, which is where the account's "Rejoin" goes (/memberships-and-passes
 * #memberships), found as the Session Passes' page is: the first made, should two pages hold them, with the Section ID
 * an editor gave its first Memberships module (null with none: it is then `memberships`, W81's).
 */
export const MEMBERSHIPS_PAGE_QUERY = `*[_type == "contentPage" && ${PUBLISHED} && defined(slug.current) && count(modules[_type == "memberships"]) > 0]
  | order(_createdAt asc)[0]{"slug": slug.current, "isHome": ${IS_HOME}, "sectionId": modules[_type == "memberships"][0].sectionId}`

/** The one gift card (WQ19): the first made, should there ever be two. Its two galleries, swapped by the page's switch. */
export const GIFT_CARD_QUERY = `*[_type == "giftCardType" && ${PUBLISHED}] | order(_createdAt asc)[0]{
  "id": _id, name, ${CATEGORY},
  "physicalGallery": ${galleryAt('physicalGallery')},
  "digitalGallery": ${galleryAt('digitalGallery')},
  "description": ${richTextAt('description')}, "terms": ${richTextAt('terms')}, "seo": ${seoAt('seo')}
}`

/**
 * W77: every add-on's picture, for the booking panel's add-on cards: its first image (the one the staff app shows), null
 * with none or one that has no file. An add-on's `images` is a list of plain images each with its own alt text, older
 * than the `media` block (WQ43) and read by the Worker's Sanity webhook, so it is read as it is. Which add-ons are on
 * sale, their names and their prices come from the Worker.
 */
export const ADDONS_QUERY = `*[_type == "addon" && ${PUBLISHED}] | order(_createdAt asc){"id": _id, "picture": ${pictureAt('images[0]')}}`

/**
 * W90d4 (WQ183): every session type's picture, by its document id: its first image (the one the staff app shows), null
 * with none or one that has no file. For a session's line wherever a line has a picture box: the bag and the checkout
 * summary (the booking panel keeps it with the line it adds), the confirmation's card and a guest's waiver card. A
 * service type's `images` is a list of plain images, as an add-on's (picture-only on purpose: WQ90 amended).
 */
export const SERVICE_TYPE_PICTURES_QUERY = `*[_type == "serviceType" && ${PUBLISHED}] | order(_createdAt asc){"id": _id, "picture": ${pictureAt('images[0]')}}`

/** W90d4 (WQ183): the same for every session pass type (the passes the Session Pass cards sell), for a pass's line. */
export const PASS_TYPE_PICTURES_QUERY = `*[_type == "sessionPassType" && ${PUBLISHED}] | order(_createdAt asc){"id": _id, "picture": ${pictureAt('images[0]')}}`

/** W126: the same for every membership plan (the plans the Membership cards sell), for a membership's line. */
export const PLAN_PICTURES_QUERY = `*[_type == "membershipPlan" && ${PUBLISHED}] | order(_createdAt asc){"id": _id, "picture": ${pictureAt('images[0]')}}`

/**
 * W111: every published document sitemap.xml asks about, with when it last changed: those with a page of their own, and
 * the settings of the three listings. Which of them show is settled in lib/seo/sitemap.ts.
 */
export const SITEMAP_QUERY = `*[_type in ["contentPage", "infoPage", "product", "giftCardType", "shopSettings", "event", "eventsSettings", "blogPost", "blogSettings"] && ${PUBLISHED}]{"id": _id, "type": _type, "slug": slug.current, "isHome": coalesce(${IS_HOME}, false), "updatedAt": _updatedAt}`

/**
 * W72a: the document of one type ($type) that had this slug ($slug) before and has another now: where an old
 * address has moved to (./redirects.ts). Never the document that has the slug now, so an address can't be sent to
 * itself. The Studio lets one document of a type hold an old slug; should two, the one changed last.
 */
export const MOVED_SLUG_QUERY = `*[_type == $type && ${PUBLISHED} && $slug in previousSlugs && defined(slug.current) && slug.current != $slug]
  | order(_updatedAt desc)[0]{"slug": slug.current, "isHome": ${IS_HOME}}`
