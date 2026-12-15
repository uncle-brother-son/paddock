/**
 * W92z2 (the W92z audit's M-a11y 1 and 3): for an element a screen reader listens to (`role="status"`, `aria-live`)
 * that is drawn where its words go. It has to be in the page, and drawn, BEFORE its words arrive, or they may not be
 * read out: one made together with its words, or `display: none` until it has them (`empty:hidden`), is often skipped.
 * So it is always there, and while it is empty it is taken out of the flow instead: it has no size and takes no gap in
 * a column, yet a screen reader knows it. With words in it, it sits where it is drawn. Nothing on screen changes.
 */
export const THERE_WHEN_EMPTY = 'empty:absolute'
