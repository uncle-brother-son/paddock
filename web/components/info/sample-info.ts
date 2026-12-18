import type { InfoPartsOf } from '@/components/info/InfoParts'
import type { InfoMenu, RichText, SectionText } from '@/lib/sanity/schemas'

// W90c2: what the info pages' stories (and the waiver's and the checkout popup's) are drawn from: each page as
// Sanity's read of it answers (lib/sanity/queries.ts: INFO_PAGE_QUERY), with Figma's own words for everything Figma
// draws (03 Designs - Stage 2: Health & Safety 2048:47596, Terms & Conditions 2048:47335, Privacy 2048:47162, Lost &
// Found 2048:47803). Figma draws only each page's first section open: the text of every other section is this file's
// own stand-in (`TO_COME`), never the site's.

const span = (key: string, text: string, marks: string[] = []) => ({ _type: 'span' as const, _key: key, text, marks })
const block = (key: string, text: string) => ({ _type: 'block' as const, _key: key, style: 'normal' as const, listItem: null, level: null, children: [span(`${key}s`, text)], markDefs: [] })

/** A paragraph of rich text. */
export const paragraph = (key: string, text: string): RichText[number] => block(key, text)
/** A bullet. */
const bullet = (key: string, text: string): SectionText[number] => ({ ...block(key, text), listItem: 'bullet', level: 1 })
/** A sub-heading inside a section's text (the Studio's Sub-heading style). */
const sub = (key: string, text: string): SectionText[number] => ({ ...block(key, text), style: 'h3' })
/** W90c10 (WQ173): a sub-heading with no number (the Studio's Sub-heading (no number)). */
const plainSub = (key: string, text: string): SectionText[number] => ({ ...block(key, text), style: 'h4' })

/** Not Figma's: the text of a section Figma draws shut. */
const TO_COME = 'The words of this section are to come.'
const shut = (key: string, heading: string) => ({ key, heading, body: [paragraph(`${key}p`, TO_COME)] })

export const HEALTH_AND_SAFETY_INTRO = 'By making a booking and using the facilities at The Paddock Wellness Club, you acknowledge that you have read, understood and agree to the following health and safety guidelines.'
export const HEALTH_AND_SAFETY_CLOSING = "The Paddock Wellness Club reserves the right to refuse or terminate participation where a guest's behaviour presents a risk to themselves, other guests or staff."

/** Section 1's six bullets, as drawn on the info page and in the checkout's popup. */
export const HEALTH_AND_SAFETY_BULLETS = [
  'You confirm that, to the best of your knowledge, you are fit to participate in sauna and cold plunge activities and have no medical conditions that would make participation unsafe.',
  'Sauna and cold plunge experiences involve exposure to extreme temperatures and may not be suitable for individuals with cardiovascular conditions, high or low blood pressure, respiratory conditions, epilepsy, a history of fainting or other relevant medical concerns.',
  "If you are pregnant, taking medication that may affect your body's response to heat or cold, or have any concerns about your health, you should seek advice from a qualified healthcare professional before participating.",
  'You must not use the facilities while under the influence of alcohol or recreational drugs.',
  'If you are feeling unwell, experiencing a fever, or have a contagious illness, skin infection or other transmissible condition, you must refrain from using the facilities until it is safe to return.',
  'If you are unsure whether sauna or cold plunge use is appropriate for you, you must seek medical advice before participating.',
]

export const HEALTH_AND_SAFETY_HEADINGS = [
  'Health & Medical Conditions',
  'Understanding & Accepting the Risks',
  'Customer Responsibilities',
  'Liability',
  'Age Restrictions',
  'Personal Belongings',
  'Farm & Outdoor Environment',
  'Acknowledgement & Agreement',
]

/**
 * Health & Safety (2048:47596 / 2031:46661). The closing line is drawn on a guest's waiver page (1303:43647) and in
 * the checkout's popup (1292:41956), not on the info page's own frame: Sanity holds one page, so it is on all three.
 */
export const HEALTH_AND_SAFETY: InfoPartsOf & { title: string } = {
  title: 'Health & Safety',
  subHeading: 'Sauna & Cold Plunge Disclaimer',
  lastUpdated: '2026-10-20',
  intro: [paragraph('i', HEALTH_AND_SAFETY_INTRO)],
  body: [],
  sections: HEALTH_AND_SAFETY_HEADINGS.map((heading, index) =>
    index === 0 ? { key: 'hs1', heading, body: HEALTH_AND_SAFETY_BULLETS.map((words, at) => bullet(`hs1-${at}`, words)) } : shut(`hs${index + 1}`, heading),
  ),
  closing: [paragraph('c', HEALTH_AND_SAFETY_CLOSING)],
}

export const TERMS_HEADINGS = [
  'Bookings & Payments',
  'Cancellations, Refunds & Rescheduling',
  'Age Restrictions',
  'Health, Safety & Participation',
  'Sauna Etiquette & Safety',
  'Cold Plunge Guidelines & Safety',
  'Guest Conduct & Facility Rules',
  'Memberships',
  'Private Hire & Group Bookings',
  'Gift Cards & Vouchers',
  'Working Farm & Outdoor Environment',
  'Personal Belongings & Parking',
  'Damage to Property',
  'Changes to Facilities & Services',
  'Liability',
  'Privacy & Personal Information',
  'Changes to Terms & Conditions',
  'Governing Law',
  'Contact Us',
]

/** Terms & Conditions (2048:47335 / 1287:38288): three paragraphs of intro, 19 sections, the first with sub-headings, two closing paragraphs. */
export const TERMS: InfoPartsOf & { title: string } = {
  title: 'Terms & Conditions',
  subHeading: 'The Paddock Wellness Club',
  lastUpdated: '2026-10-20',
  intro: [
    paragraph('i1', 'Welcome to The Paddock Wellness Club. We aim to provide a safe, welcoming and relaxing environment where guests can enjoy the benefits of sauna bathing, cold water immersion and time spent in nature.'),
    paragraph('i2', 'By making a booking, purchasing a membership or gift voucher, or using our facilities, you agree to the following Terms & Conditions.'),
    paragraph('i3', 'Please read these carefully before your visit.'),
  ],
  body: [],
  sections: TERMS_HEADINGS.map((heading, index) =>
    index === 0
      ? {
          key: 't1',
          heading,
          body: [
            sub('t1a', 'Making a Booking'),
            paragraph('t1b', 'All standard sessions must be booked in advance through our online booking system unless otherwise arranged with The Paddock Wellness Club.'),
            paragraph('t1c', 'Full payment is required at the time of booking to secure your place.'),
            paragraph('t1d', 'All bookings are subject to availability, and spaces are allocated on a first-come, first-served basis.'),
            sub('t1e', 'Session Pricing'),
            paragraph('t1f', 'Session prices vary depending on the day, time and type of experience booked.'),
            paragraph('t1g', 'The applicable price will be clearly displayed during the booking process.'),
            paragraph('t1h', 'We reserve the right to change our prices at any time. Price changes will not affect bookings already confirmed and paid for.'),
            sub('t1i', 'Booking Confirmation'),
            paragraph('t1j', 'A confirmation email will be issued following a successful booking.'),
            paragraph('t1k', 'Customers are responsible for checking their booking details and contacting us promptly if anything appears incorrect.'),
          ],
        }
      : shut(`t${index + 1}`, heading),
  ),
  closing: [
    paragraph('c1', 'By completing your booking, you confirm that you have read and agree to these Terms & Conditions and acknowledge the applicable Health & Safety Waiver.'),
    paragraph('c2', 'We look forward to welcoming you to The Paddock Wellness Club.'),
  ],
}

/**
 * W90c10 (WQ173): Terms & Conditions with its fifth section's text mixing numbered sub-headings and ones with no number
 * (as the lead will enter Terms' bold lines). Not drawn by Figma: the section's words are this file's own stand-ins.
 */
export const TERMS_MIXED_SECTION = 5
export const TERMS_MIXED: InfoPartsOf & { title: string } = {
  ...TERMS,
  sections: TERMS.sections.map((section, index) =>
    index === TERMS_MIXED_SECTION - 1
      ? {
          ...section,
          body: [
            sub('t5a', 'Sauna Sessions'),
            paragraph('t5b', 'Allow time to cool down between rounds.'),
            plainSub('t5c', 'Swimwear'),
            paragraph('t5d', 'Swimwear must be worn in every part of the club.'),
            plainSub('t5e', 'Towels'),
            paragraph('t5f', 'Bring a towel to sit on in the sauna.'),
            sub('t5g', 'Leaving the Sauna'),
            paragraph('t5h', 'Leave slowly and sit for a moment if you feel light-headed.'),
          ],
        }
      : section,
  ),
}

export const PRIVACY_HEADINGS = [
  'Who We Are',
  'Information We Collect',
  'How We Use Your Information',
  'Our Lawful Bases for Processing',
  'Bookings and Memberships',
  'Gift Vouchers',
  'Health and Safety',
  'Marketing Communications',
  'Who We Share Your Information With',
  'How Long We Keep Your Information',
  'Cookies',
  'Keeping Your Information Secure',
  'Your Data Protection Rights',
  'Complaints',
  'Changes to This Privacy Policy',
  'Contact Us',
]

/** Privacy (2048:47162 / 1291:38816): 16 sections, the first of paragraphs, no closing text. */
export const PRIVACY: InfoPartsOf & { title: string } = {
  title: 'Privacy Policy',
  subHeading: 'The Paddock Wellness Club',
  lastUpdated: '2026-10-20',
  intro: [
    paragraph('i1', 'At The Paddock Wellness Club, we value your privacy and are committed to protecting your personal information.'),
    paragraph('i2', 'This Privacy Policy explains what information we collect, why we collect it, how we use it, who we share it with and the rights you have regarding your personal data.'),
    paragraph('i3', 'We process personal information in accordance with applicable UK data protection legislation, including the UK General Data Protection Regulation (UK GDPR) and the Data Protection Act 2018.'),
  ],
  body: [],
  sections: PRIVACY_HEADINGS.map((heading, index) =>
    index === 0
      ? {
          key: 'p1',
          heading,
          body: [
            paragraph('p1a', 'The Paddock Wellness Club is a wellness facility located at Parrock Lane, Old Town, Hebden Bridge, West Yorkshire.'),
            paragraph('p1b', 'Data controller: The Paddock Wellness Club Ltd'),
            paragraph('p1c', 'Contact email: info@thepaddockwellnessclub.co.uk'),
            paragraph('p1d', 'For the purposes of data protection legislation, we are responsible for determining how and why your personal information is processed.'),
          ],
        }
      : shut(`p${index + 1}`, heading),
  ),
  closing: [],
}

/** Lost & Found (2048:47803 / 1291:39233): no sub-heading, no date, no sections that open: an intro and plain text under headings with no numbers. */
export const LOST_AND_FOUND: InfoPartsOf & { title: string } = {
  title: 'Lost & Found Policy',
  subHeading: null,
  lastUpdated: null,
  intro: [
    paragraph(
      'i',
      "At The Paddock Wellness Club, we want every visit to be as relaxing and enjoyable as possible. We understand that personal belongings can occasionally be left behind, so we've established the following Lost & Found Policy to help reunite guests with their items while keeping our facilities clean, safe and welcoming.",
    ),
  ],
  body: [
    sub('g', 'General Guidelines'),
    bullet('g1', 'Lost Property: Any belongings found on our premises will be collected by our team and stored in a designated lost property area where appropriate.'),
    bullet('g2', "Reporting Lost Items: If you believe you've left something behind, please contact us as soon as possible with a description of the item and the date of your visit."),
    bullet('g3', 'Personal Responsibility: We encourage all guests to check their changing rooms, lockers and surrounding areas before leaving.'),
    sub('r', 'Retention Periods'),
    paragraph('r1', 'To maintain hygiene and manage storage space, the following retention periods apply:'),
    bullet('r2', 'Wet Clothing & Towels: Wet or heavily soiled clothing and towels may be disposed of at the end of the day for hygiene reasons.'),
    bullet('r3', 'Water Bottles: Reusable water bottles will be kept for up to 7 days before being responsibly disposed of or recycled.'),
    bullet('r4', 'Valuable Items: Jewellery, watches, electronic devices and other valuable belongings will be securely stored for a minimum of 30 days. Where possible, we will make reasonable efforts to identify and contact the owner.'),
    bullet('r5', 'Other Personal Belongings: Clothing, footwear and other general items will be kept for up to 14 days.'),
    sub('c', 'Claiming Lost Property'),
    paragraph('c1', "If you've left something behind, please get in touch with our team."),
    paragraph('c2', 'To help us locate and return your belongings, we may ask you to:'),
    bullet('c3', 'Provide a description of the missing item.'),
    bullet('c4', 'Confirm the date and approximate time of your visit.'),
    bullet('c5', 'Verify ownership where necessary.'),
    paragraph('c6', 'Lost property can be collected from The Paddock Wellness Club during our opening hours, preferably by prior arrangement.'),
    sub('u', 'Unclaimed Items'),
    paragraph('u1', 'Items that remain unclaimed beyond the stated retention periods may be donated to charity, recycled or responsibly disposed of, where lawful and appropriate.'),
    paragraph('u2', 'We will take additional care when dealing with valuable items and comply with any applicable legal requirements before disposing of unclaimed property.'),
    sub('p', 'Responsibility for Personal Belongings'),
    paragraph('p1', 'Guests are responsible for looking after their personal belongings while visiting'),
  ],
  sections: [],
  closing: [],
}

/** A page not moved to the new parts yet: only its title and the older text, as the live pages are until the lead enters their words. */
export const NOT_MOVED_YET: InfoPartsOf & { title: string } = {
  title: 'Shipping & Returns',
  subHeading: null,
  lastUpdated: null,
  intro: [],
  body: [paragraph('b', 'To be written.')],
  sections: [],
  closing: [],
}

/**
 * Manage Cookies with its button (W116, WQ373): an intro, "Change cookie settings", which opens the cookie settings, and
 * sections under it. No frame of its own: the Health & Safety layout with Figma's filled Button.
 */
export const MANAGE_COOKIES: InfoPartsOf & { title: string } = {
  title: 'Manage Cookies',
  subHeading: null,
  lastUpdated: '2026-12-17',
  intro: [paragraph('i', 'We use a small number of cookies to run this site and, with your consent, to understand how it is used. You can change your choice at any time.')],
  button: { text: 'Change cookie settings', link: { destination: 'cookieSettings', document: null, url: null, sectionId: null } },
  body: [],
  sections: [shut('c1', 'What Cookies Are'), shut('c2', 'Changing Your Choices')],
  closing: [],
}

/** Every info page, in the order WQ158's brief gives the side menu (the Studio's "Order in the Left Menu"). */
export const SAMPLE_INFO_MENU: InfoMenu = [
  { title: 'Terms & Conditions', slug: 'terms-and-conditions' },
  { title: 'Privacy Policy', slug: 'privacy-policy' },
  { title: 'Health & Safety', slug: 'health-and-safety' },
  { title: 'Shipping & Returns', slug: 'shipping-and-returns' },
  { title: 'Lost & Found Policy', slug: 'lost-and-found-policy' },
  { title: 'Manage Cookies', slug: 'manage-cookies' },
]
