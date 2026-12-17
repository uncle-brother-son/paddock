/**
 * A gift card's code as it is compared (W110): capitals, with no spaces or dashes of any kind. The club's own codes
 * (`PWC-XXXXXXXX`) and the ones brought across from Wix are both found however they are typed. The database's side is
 * GIFT_CARD_KEY_SQL (server/rules/orders/gift-card-code.ts); the import's is scripts/import-wix/files.mjs.
 */
export const codeKey = (code: string): string => code.replace(/[\s\p{Pd}]/gu, '').toUpperCase()
