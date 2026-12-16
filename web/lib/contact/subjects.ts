// Brief W102: what a message sent with the Contact page's form can be about (Wayne's list, in his order). The form's Subject
// field, the Worker's route and emails, and the Studio's list on a link to the Contact page all take it from here, so it
// imports nothing (the Studio can't read the site's "@/" paths).
//
// `id` is what is kept: in the message's row and in a link's address (/contact?subject=exclusive-hire). Changing one
// would leave saved messages and links naming nothing, so a label can change and an id can't.
export const CONTACT_SUBJECTS = [
  { id: 'general', label: 'General enquiry' },
  { id: 'bookings', label: 'Bookings' },
  { id: 'memberships-passes', label: 'Memberships & passes' },
  { id: 'exclusive-hire', label: 'Exclusive hire' },
  { id: 'events', label: 'Events' },
  { id: 'gift-cards-shop', label: 'Gift cards & shop' },
  { id: 'other', label: 'Other' },
] as const

export type ContactSubject = (typeof CONTACT_SUBJECTS)[number]['id']

export const CONTACT_SUBJECT_IDS = CONTACT_SUBJECTS.map((subject) => subject.id) as [ContactSubject, ...ContactSubject[]]

/** The part of a link's address that says which subject the form opens with. */
export const CONTACT_SUBJECT_PARAM = 'subject'

/** Where the page the form is on is found in Sanity: only a link to it can carry a subject. */
export const CONTACT_PAGE_ID = 'page-contact'

/** A subject's words, or null for one the form doesn't have. */
export const contactSubjectLabel = (id: string | null | undefined): string | null => CONTACT_SUBJECTS.find((subject) => subject.id === id)?.label ?? null

/** The subject a link asks the form to open with; null when it asks for none, or for one the form doesn't have. */
export const contactSubjectFrom = (asked: string | null | undefined): ContactSubject | null => CONTACT_SUBJECTS.find((subject) => subject.id === asked)?.id ?? null
