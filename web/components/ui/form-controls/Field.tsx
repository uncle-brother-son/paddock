'use client'

import { useId, type ComponentPropsWithoutRef, type Ref } from 'react'

import { Icon } from '@/components/brand/Icon'
import { InfoNote } from '@/components/ui/InfoNote'

import { TYPED_TEXT } from './typed-text'

// Figma "Input" (03 UI, 948:9227) and "TextField" (1389:39131): a field on Surface/Card with 4px corners, 16px to
// its left, its words in Copy 14. Its states, as drawn: empty (the prompt in Text/Muted Primary), focus
// (Surface/Card Selected), full (the words in Text/Primary) and error (Surface/Card Error, with the message beneath
// in Copy 12 and Text/Error) and, an Input only, disabled. A note (a counter) and the message sit 8px under the
// field, 16px in, with 4px beneath.
//
// By the build standards (docs/build-standards.md, section 1: Forms) the prompt inside the field is also its hidden
// label, the message is tied to the field (`aria-describedby`, `aria-invalid`) and read out when it appears, and a
// field shows its designed focus state. W92z2 (the W92z audit's M-a11y 6; Wayne, 14 Dec): and, for the keyboard
// only, the site's focus ring as well (app/globals.css), in its error state too: it sets no outline of its own aside.

/**
 * What both fields share. Their words are Copy 14 untrimmed (16px under 768px: WQ252, typed-text.ts): a field draws its
 * own line, so its height is set from the capitals below.
 */
const FIELD = `block w-full rounded-s pl-16 ${TYPED_TEXT} text-text-primary transition-colors duration-short ease-smooth placeholder:text-text-muted-primary`

const fill = (wrong: boolean): string => (wrong ? 'bg-surface-card-error' : 'bg-surface-card focus:bg-surface-card-selected')

/**
 * Figma "Input", State=disabled (956:17481): Surface/Card Disabled with its words in Text/Muted Primary. A browser
 * dims a disabled field's words by itself (Safari, by their fill colour): here they are the token's colour, whole.
 */
const DISABLED = 'disabled:bg-surface-card-disabled disabled:text-text-muted-primary disabled:opacity-100 disabled:[-webkit-text-fill-color:currentColor]'

type Shared = {
  /** The prompt inside the field while it is empty, and its name for a screen reader. */
  label: string
  value: string
  onValue: (value: string) => void
  /** What is wrong with it, in words; null or left out when nothing is. */
  error?: string | null
  /** A line under the field in Text/Muted Primary (a counter). It is read with the field, not each time it changes. */
  note?: string | null
  className?: string
}

/** The lines under a field: the note, then the message. The message's place is always there, so its arrival is read out. */
function Beneath({ note, noteId, error, errorId }: { note: string | null; noteId: string; error: string | null; errorId: string }) {
  return (
    <>
      {note ? (
        <p id={noteId} className="mt-8 px-16 text-copy-12 text-text-muted-primary">
          {note}
        </p>
      ) : null}
      <div aria-live="polite">
        {error ? (
          <p id={errorId} data-field-error="" className="mt-8 px-16 text-copy-12 text-text-error">
            {error}
          </p>
        ) : null}
      </div>
    </>
  )
}

const described = (note: string | null, noteId: string, error: string | null, errorId: string): { 'aria-describedby'?: string } => {
  const ids = [error ? errorId : null, note ? noteId : null].filter((id) => id !== null)
  return ids.length > 0 ? { 'aria-describedby': ids.join(' ') } : {}
}

type TextInputProps = Shared &
  Omit<ComponentPropsWithoutRef<'input'>, 'value' | 'onChange' | 'className' | 'placeholder' | 'id'> & {
    ref?: Ref<HTMLInputElement>
    /**
     * W90a: Figma Input's "Show Icon" (948:9227): an icon at the field's right, in its own box 6px in from the edge
     * (Figma's 30px "menu", drawn 32 as InputWithSubmit's arrow: the nearest step, Wayne 24 Nov), in Text/Muted
     * Primary as the checkout draws its `info`. Figma gives it no action and no words, so it is decoration only.
     */
    icon?: 'info' | null
    /**
     * W90a2: what the `info` icon says when pressed or pointed at (components/ui/InfoNote.tsx): its name for a screen
     * reader and its words. Left out, the icon stays decoration.
     */
    iconNote?: { name: string; words: string } | null
    /** The field's own id (a checkout field that CheckoutNotice links to); one of its own when left out. */
    id?: string
  }

/**
 * One line (Figma "Input"): 16px above and below its capitals, as the option chips beside it (42px for Copy 14).
 * The browser sets the line in the middle of the field.
 */
export function TextInput({ label, value, onValue, error = null, note = null, className, type = 'text', ref, icon = null, iconNote = null, id: givenId, ...rest }: TextInputProps) {
  const ownId = useId()
  const id = givenId ?? ownId
  const input = (
    <input
      ref={ref}
      id={id}
      type={type}
      value={value}
      onChange={(event) => onValue(event.target.value)}
      placeholder={label}
      aria-invalid={error !== null}
      {...described(note, `${id}-note`, error, `${id}-error`)}
      className={`${FIELD} h-[calc(1cap_+_var(--spacing-32))] ${icon ? 'pr-40' : 'pr-6'} ${fill(error !== null)} ${DISABLED}`}
      {...rest}
    />
  )
  return (
    <div data-field="" className={`flex flex-col ${note || error ? 'pb-4' : ''} ${className ?? ''}`}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      {icon ? (
        <div className="relative">
          {input}
          {iconNote ? (
            <InfoNote name={iconNote.name} words={iconNote.words} className="absolute inset-y-0 right-6 w-32" />
          ) : (
            <span aria-hidden="true" data-field-icon={icon} className="pointer-events-none absolute inset-y-0 right-6 flex w-32 items-center justify-center text-text-muted-primary">
              <Icon name={icon} />
            </span>
          )}
        </div>
      ) : (
        input
      )}
      <Beneath note={note} noteId={`${id}-note`} error={error} errorId={`${id}-error`} />
    </div>
  )
}

type TextAreaProps = Shared & Omit<ComponentPropsWithoutRef<'textarea'>, 'value' | 'onChange' | 'className' | 'placeholder' | 'id' | 'rows'> & { ref?: Ref<HTMLTextAreaElement> }

/** A TextArea's words start as an Input's: the first line's capitals 16px from the top. */
const AREA_TOP = 'pt-[calc(var(--spacing-16)_-_(1lh_-_1cap)_/_2)]'

/**
 * Several lines (Figma "TextField", as the Gift Card page has it: 66px): room for two lines at rest, the first line's
 * capitals 16px from the top as an Input's are. It grows a line at a time as the words need (W83, Wayne 27 Nov: so a
 * whole gift message always shows, never scrolling inside it); it can't be dragged bigger.
 *
 * Its height is an unseen copy of its words in the same grid cell, wrapped as the field wraps them: the grid's row is
 * as tall as the copy, and the field is stretched to the row. No script measures it.
 */
export function TextArea({ label, value, onValue, error = null, note = null, className, ref, ...rest }: TextAreaProps) {
  const id = useId()
  return (
    <div data-field="" className={`flex flex-col ${note || error ? 'pb-4' : ''} ${className ?? ''}`}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className="grid">
        {/* The copy: the field's words and padding, and 4px more beneath, so two lines are Figma's 66px (the capitals
            of the first, 4px, and a whole line, with 16px above and below) and each line more adds one line. The
            space after the words keeps a last empty line. */}
        <div
          aria-hidden="true"
          data-field-copy=""
          className={`${FIELD} pr-6 invisible col-start-1 row-start-1 min-h-[calc(1cap_+_1lh_+_var(--spacing-4)_+_var(--spacing-32))] whitespace-pre-wrap [overflow-wrap:break-word] ${AREA_TOP} pb-[calc(var(--spacing-16)_-_(1lh_-_1cap)_/_2_+_var(--spacing-4))]`}
        >
          {`${value} `}
        </div>
        <textarea
          ref={ref}
          id={id}
          rows={1}
          value={value}
          onChange={(event) => onValue(event.target.value)}
          placeholder={label}
          aria-invalid={error !== null}
          {...described(note, `${id}-note`, error, `${id}-error`)}
          className={`${FIELD} pr-6 col-start-1 row-start-1 resize-none overflow-hidden [overflow-wrap:break-word] ${AREA_TOP} pb-0 ${fill(error !== null)}`}
          {...rest}
        />
      </div>
      <Beneath note={note} noteId={`${id}-note`} error={error} errorId={`${id}-error`} />
    </div>
  )
}
