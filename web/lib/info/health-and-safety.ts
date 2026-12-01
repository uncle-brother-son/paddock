// W90c2 (WQ156, WQ157): the Health & Safety info page is the waiver. The checkout's safety tick opens it, a guest's
// waiver page draws it, and its Last updated date is the version a signature records. The Worker reads that date by
// this same slug (server/rules/orders/waiver-version.ts: `HEALTH_AND_SAFETY_SLUG`; lib/info/info.test.ts holds the two
// together), and the Studio asks for the date on the page with this slug (studio/lib/checks.ts).

/** The Health & Safety info page's address, after /info/. */
export const HEALTH_AND_SAFETY_SLUG = 'health-and-safety'
