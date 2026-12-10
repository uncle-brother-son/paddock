/**
 * The text style of anything typed into, and of the prompt in its place: Copy 14 as Figma draws it, and 16px under 768px
 * wide (WQ252, Wayne, 10 Dec). A phone (iOS Safari) zooms the page in on a field whose words are smaller than 16px as it
 * takes focus, and leaves it zoomed. Only the size changes: the line is still 1.4 of it, and a field sized from its
 * capitals (`1cap`) keeps its 16px above and below them.
 *
 * Untrimmed: a field draws its own line, so its height is set from the capitals by whoever uses this (Field.tsx).
 *
 * Used by every field of the site (Field.tsx, CodeInput.tsx, InputWithSubmit.tsx; PriceStepper.tsx has its own words'
 * style and takes the size alone) and by the boxes Stripe's card fields stand in: Stripe's frame is out of the
 * stylesheet's reach, so it is handed the size its box has (lib/checkout/field-look.ts).
 */
export const TYPED_TEXT = `text-copy-14 [text-box-trim:none] max-md:text-16`
