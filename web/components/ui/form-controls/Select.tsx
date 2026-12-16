import { useId, type KeyboardEvent, type Ref } from 'react'

import { Icon } from '@/components/brand/Icon'

/** One choice of the list: what the browser's list shows, and the value it stands for. */
export type SelectOption = { value: string; label: string }

type SelectProps = {
  /** What is being chosen: its name for a screen reader, and the words drawn on it while nothing is chosen. */
  label: string
  /** The value of the choice made; empty while none is. */
  value: string
  options: readonly SelectOption[]
  onValue: (value: string) => void
  disabled?: boolean
  /**
   * W102: what is wrong with the choice, in words, or null for nothing: given at all, the list can be wrong, and has a
   * place under it for the words. Left out, it is a list with nothing to go wrong (the account's menu).
   */
  error?: string | null
  /** W102: a screen reader is told a choice has to be made. */
  required?: boolean
  ref?: Ref<HTMLSelectElement>
  name?: string
  autoComplete?: string
  /** W92z2: a key pressed on the list, and the focus leaving it (the account's menu waits for Enter after a key). */
  onKeyDown?: (event: KeyboardEvent<HTMLSelectElement>) => void
  onBlur?: () => void
  className?: string
}

/**
 * Figma "Select" (03 UI, 947:3179): a field-sized list to choose from. Surface/Card over Surface/Primary with 4px
 * corners, 16px to the left of its words in Copy 14 and Text/Primary, and at its right, 6px in from the top, right
 * and bottom, a square on Surface/Card with 4px corners holding the chevron. Under a mouse it is Surface/Card
 * Selected (State=hover); disabled, Surface/Card Disabled with its words and its chevron in Text/Muted Primary.
 *
 * It is as tall as an Input (components/ui/form-controls/Field.tsx: 16px above and below Copy 14's capitals, Figma's 42px), so the
 * two sit level in a form, and the chevron's square is what the 6px leaves (Figma's 30px).
 *
 * The control drawn is a real <select> lying unseen over it, as the Shop's ALL and SORT have (ShopSelect): a press
 * opens the browser's own list, on a phone its own picker, and the keyboard works as on any select. Figma draws it
 * no focus state, so it gets the keyboard's ring, round what is seen (`has-keyboard-focus`, app/globals.css).
 *
 * W102: nor does Figma draw it wrong. Wayne (15 Dec): as the fields are (./Field.tsx): Surface/Card Error, with the
 * message beneath in Copy 12 and Text/Error, 8px under it and 16px in, tied to the list and read out as it comes.
 */
export function Select({ label, value, options, onValue, disabled = false, error, required = false, ref, name, autoComplete, onKeyDown, onBlur, className }: SelectProps) {
  const errorId = `${useId()}-error`
  const chosen = options.find((option) => option.value === value)
  const fill = disabled ? 'bg-surface-card-disabled text-text-muted-primary' : error ? 'bg-surface-card-error text-text-primary' : 'bg-surface-card text-text-primary hover:bg-surface-card-selected'
  const list = (
    <div data-select="" className={`rounded-s bg-surface-primary ${error === undefined ? (className ?? '') : ''}`}>
      <div
        className={`relative flex h-[calc(1cap_+_var(--spacing-32))] items-center rounded-s py-6 pr-6 pl-16 text-copy-14 [text-box-trim:none] transition-colors duration-long ease-smooth has-keyboard-focus:outline-2 has-keyboard-focus:outline-offset-2 has-keyboard-focus:outline-text-primary ${fill}`}
      >
        <span className="min-w-0 flex-1 overflow-x-clip text-copy-14 text-ellipsis whitespace-nowrap">{chosen ? chosen.label : label}</span>
        <span className="flex aspect-square h-full shrink-0 items-center justify-center rounded-s bg-surface-card">
          <Icon name="chevron" />
        </span>
        <select
          ref={ref}
          aria-label={label}
          {...(required ? { required } : {})}
          {...(error === undefined ? {} : { 'aria-invalid': error !== null })}
          {...(error ? { 'aria-describedby': errorId } : {})}
          value={value}
          disabled={disabled}
          {...(name ? { name } : {})}
          {...(autoComplete ? { autoComplete } : {})}
          onChange={(event) => onValue(event.target.value)}
          {...(onKeyDown ? { onKeyDown } : {})}
          {...(onBlur ? { onBlur } : {})}
          // Copy 16: a phone zooms into a field whose words are smaller than 16px, seen or not.
          className={`absolute inset-0 size-full appearance-none text-copy-16 opacity-0 ${disabled ? 'cursor-default' : 'cursor-pointer'}`}
        >
          {/* Nothing chosen yet: the prompt is the list's first line, and can't be chosen. */}
          {chosen ? null : (
            <option value="" disabled>
              {label}
            </option>
          )}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  )
  if (error === undefined) return list
  return (
    <div data-field="" className={`flex flex-col ${error ? 'pb-4' : ''} ${className ?? ''}`}>
      {list}
      <div aria-live="polite">
        {error ? (
          <p id={errorId} data-field-error="" className="mt-8 px-16 text-copy-12 text-text-error">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  )
}
