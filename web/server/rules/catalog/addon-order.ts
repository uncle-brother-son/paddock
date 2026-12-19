// W124 (WQ430): the one order add-ons are listed in, set by dragging them in the Studio.

/**
 * The order of `addons a`, wherever add-ons are listed: as they are dragged in Sanity (each document's `orderRank`, kept
 * in `sort_rank` by the webhook; migration 059), then any with no rank, by name. A rank is compared letter by letter, as
 * Sanity compares it (COLLATE "C"), never by a language's rules.
 */
export const ADDON_ORDER_SQL = 'a.sort_rank COLLATE "C" NULLS LAST, a.name, a.id'
