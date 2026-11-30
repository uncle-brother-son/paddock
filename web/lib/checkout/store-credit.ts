// W90a (WQ129; W89a plan Q2): the store credit row's stepper. Ticked, it uses the Worker's most (`storeCredit.most`,
// "36.50"); the stepper lowers it in £1 steps (Figma's PriceStepper, whole pounds). Only the stepper's own whole pounds
// are worked out here, from the Worker's text; what is used and what is left to pay are the Worker's answer to the
// amount sent, never the page's.

const MONEY = /^(\d+)(?:\.(\d{1,2}))?$/

/** The whole pounds the stepper stands at for an amount: "36.50" is 37 (the most, pence and all), "35.00" is 35. */
export function stepperPounds(amount: string): number {
  const parts = MONEY.exec(amount.trim())
  if (!parts) return 0
  const whole = Number.parseInt(parts[1] ?? '0', 10)
  return (parts[2] ?? '').replace(/0+$/, '') === '' ? whole : whole + 1
}

/** The amount sent for the stepper's pounds: the Worker's most at the top of the stepper (pence and all), else whole pounds. */
export function amountFor(pounds: number, most: string): string {
  return pounds >= stepperPounds(most) ? most : `${Math.max(0, pounds)}.00`
}

/** What the stepper shows for an amount: "36.50", or "35" for whole pounds (WQ123: no ".00"). */
export function stepperWords(amount: string): string {
  const parts = MONEY.exec(amount.trim())
  if (!parts) return amount
  const pence = parts[2] ?? ''
  return pence.replace(/0+$/, '') === '' ? (parts[1] ?? '0') : `${parts[1] ?? '0'}.${pence.padEnd(2, '0')}`
}
