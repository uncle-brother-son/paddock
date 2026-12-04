'use client'

import { useId, type FormEvent } from 'react'

import { BusyNote, SpinnerOver } from '@/components/ui/Spinner'
import { Checkbox } from '@/components/ui/form-controls/Checkbox'
import { CodeInput } from '@/components/ui/form-controls/CodeInput'
import { TextInput } from '@/components/ui/form-controls/Field'
import { InputWithSubmit } from '@/components/ui/form-controls/InputWithSubmit'
import { fieldIdOf } from '@/lib/checkout/check'
import { CHECKOUT_COPY as COPY, INFO_NOTES } from '@/lib/checkout/words'

import { DateOfBirthInput } from './DateOfBirthInput'
import { LinkButton, SectionTitle } from './parts'

/**
 * Figma's States (ContactSection 947:2953): `guest`; `if membership in bag` (a membership or pass in the bag, signed
 * out); `login` (Log in pressed: the email to send the code to); `code` (the code sent); `logged in`; `email on file`
 * (WQ140: a guest's email that already has an account: the code was sent to it).
 */
export type ContactState = 'guest' | 'if membership in bag' | 'login' | 'code' | 'logged in' | 'email on file'

/** What Contact has on its way (WQ109: its control shows the ring): the email checked, the code sent, checked, sent again. */
export type ContactBusy = 'email' | 'send' | 'check' | 'resend'

/** The buyer's own fields in Contact (WQ131; W90d7, WQ182): which are asked, what they hold, and the words under each. */
export type ContactBuyer = {
  /** First name and Last name. */
  name: boolean
  /** Date of birth (DD/MM/YYYY), 18 or over. */
  dateOfBirth: boolean
  person: { firstName: string; lastName: string; dateOfBirth: string }
  onPerson: (change: Partial<{ firstName: string; lastName: string; dateOfBirth: string }>) => void
  errors: { firstName: string | null; lastName: string | null; dateOfBirth: string | null }
}

export type ContactSectionProps = {
  state: ContactState
  email: string
  onEmail: (email: string) => void
  /** The email's own line: a wrong address, the Worker's or Supabase's words. */
  emailError?: string | null
  /**
   * Guest and membership states: the email is checked (WQ140) when the field is left, or its arrow pressed (or Enter).
   * W90d8: `pressed` says which (a press is taken on to the code's first field if the code is then asked).
   */
  onEmailDone: (pressed: boolean) => void
  emailNews: boolean
  onEmailNews: (on: boolean) => void
  /**
   * The buyer's own fields under Email, only those still asked (null: none). WQ131: a guest's First name and Last name
   * when no other section asks for them. W90d7 (WQ182): with a membership or pass in the bag and nothing in the order
   * the buyer attends, their Date of birth too (18 or over), and a guest's name: a guest both, someone signed in with no
   * date of birth on their account the date alone (the account holds their name).
   */
  buyer: ContactBuyer | null
  /** "Log in" (guest): the login state in place. */
  onLogIn: () => void
  /** "Checkout as guest" (login, code): back to the guest state. */
  onGuest: () => void
  /** login: send the code. */
  onSendCode: () => void
  code: string
  onCode: (code: string) => void
  /** The code was wrong (CodeInput's error state); `codeError` holds the words. */
  wrongCode?: boolean
  codeError?: string | null
  resent?: boolean
  onChangeEmail: () => void
  onResend: () => void
  busy?: ContactBusy | null
  /** logged in: the first name and email the account holds. */
  me?: { firstName: string; email: string } | null
  onNotYou: () => void
  /** The Turnstile widget for the email check, drawn only when Cloudflare asks the visitor to do something. */
  security?: React.ReactNode
}

/** "Sent to bob@gmail.com  Change  Resend code" (the sign-in popup's own row), with the ring in Resend code's place while it works. */
function SentRow({ email, onChangeEmail, onResend, resent, busy }: { email: string; onChangeEmail: () => void; onResend: () => void; resent: boolean; busy: ContactBusy | null }) {
  const waiting = busy === 'check' || busy === 'resend'
  return (
    <div className="flex flex-wrap items-start gap-8">
      <p className="text-copy-12 text-text-primary">{COPY.sentTo(email.trim())}</p>
      <LinkButton onClick={onChangeEmail}>{COPY.change}</LinkButton>
      <span aria-live="polite" className="flex">
        {waiting ? (
          <button type="button" aria-disabled="true" aria-busy="true" className="relative cursor-default text-link-12 text-text-primary">
            <SpinnerOver inline>{COPY.resend}</SpinnerOver>
          </button>
        ) : resent ? (
          <span className="text-link-12 text-text-muted-primary">{COPY.resent}</span>
        ) : (
          <LinkButton onClick={onResend} disabled={busy !== null}>
            {COPY.resend}
          </LinkButton>
        )}
      </span>
      <BusyNote busy={waiting} words={busy === 'check' ? COPY.checkingCode : COPY.sendingCode} />
    </div>
  )
}

/**
 * The buyer's fields as the session's "You" draws them (Figma "Checkout — New (incl Membership)" 960:21133, its
 * SessionBookingSection's AttendeeFields I960:21141;948:10661): First name and Last name side by side (FieldRow,
 * 948:10580), then Date of birth with its ⓘ (948:10584), 8px apart. "You" and its Email are not drawn here: Contact's
 * own email is the buyer's, above. W90d2 (WQ177): the date formats as it is typed (DateOfBirthInput).
 */
function BuyerFields({ buyer }: { buyer: ContactBuyer }) {
  if (!buyer.name && !buyer.dateOfBirth) return null
  return (
    <div data-checkout-buyer="" className="flex flex-col gap-8">
      {buyer.name ? (
        <div className="flex items-start gap-8">
          <TextInput className="min-w-0 flex-1" label={COPY.firstName} autoComplete="given-name" maxLength={100} value={buyer.person.firstName} onValue={(firstName) => buyer.onPerson({ firstName })} error={buyer.errors.firstName} id={fieldIdOf('buyer.firstName')} />
          <TextInput className="min-w-0 flex-1" label={COPY.lastName} autoComplete="family-name" maxLength={100} value={buyer.person.lastName} onValue={(lastName) => buyer.onPerson({ lastName })} error={buyer.errors.lastName} id={fieldIdOf('buyer.lastName')} />
        </div>
      ) : null}
      {buyer.dateOfBirth ? <DateOfBirthInput value={buyer.person.dateOfBirth} onValue={(dateOfBirth) => buyer.onPerson({ dateOfBirth })} id={fieldIdOf('buyer.dateOfBirth')} error={buyer.errors.dateOfBirth} /> : null}
    </div>
  )
}

/**
 * Figma "ContactSection" (05 Modules > Checkout, 947:2953): "Contact" and, at its right, "Have an account? Log in"
 * (guest), "Log in or create an account" (a membership or pass in the bag) or "Checkout as guest" (login, code); then
 * the Email (Input with its ⓘ for a guest; InputWithSubmit with its arrow otherwise), "Email me with news and offers",
 * 12px apart. Code: CodeInput with "Sent to … Change · Resend code", in place (the sign-in popup's code step, the bag
 * kept). Logged in: "Logged in as Bob", the email beneath in Copy 12, muted, and "Not you?". Email on file (WQ140):
 * the words, then the code as in State=code.
 *
 * W90d7 (WQ182; not drawn, Wayne: no new styles): the buyer's own fields (`buyer`, BuyerFields) go under the email in
 * State=guest and State=if membership in bag, Contact's 12px from it as the checkbox is; and under "Logged in as" in
 * State=logged in, 12px from it (the date of birth alone: the account holds the name).
 */
export function ContactSection(props: ContactSectionProps) {
  const { state, email, onEmail, emailError = null, onEmailDone, emailNews, onEmailNews, buyer, busy = null } = props
  const messageId = useId()
  const onFileId = useId()

  if (state === 'logged in') {
    return (
      <section aria-labelledby="checkout-contact" data-checkout-section="contact" data-state={state} className="flex flex-col gap-16">
        <SectionTitle id="checkout-contact">{COPY.contact}</SectionTitle>
        <div className="flex flex-col gap-12">
          <div className="flex items-start gap-8">
            <div className="flex min-w-0 flex-1 flex-col gap-12">
              <p className="text-copy-14 text-text-primary">{COPY.loggedInAs(props.me?.firstName ?? '')}</p>
              <p className="text-copy-12 text-text-muted-primary">{props.me?.email ?? ''}</p>
            </div>
            <LinkButton onClick={props.onNotYou}>{COPY.notYou}</LinkButton>
          </div>
          {buyer ? <BuyerFields buyer={buyer} /> : null}
        </div>
      </section>
    )
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (state === 'login') props.onSendCode()
    else onEmailDone(true)
  }
  const aside =
    state === 'guest' ? (
      <div className="flex items-start gap-8 text-copy-12 text-text-muted-primary">
        <p className="text-copy-12 text-text-muted-primary">{COPY.haveAccount}</p>
        <LinkButton onClick={props.onLogIn}>{COPY.logIn}</LinkButton>
      </div>
    ) : state === 'if membership in bag' ? (
      <p className="text-copy-12 whitespace-nowrap text-text-muted-primary">{COPY.logInOrCreate}</p>
    ) : state === 'login' || state === 'code' ? (
      <LinkButton onClick={props.onGuest}>{COPY.checkoutAsGuest}</LinkButton>
    ) : null
  const codeMessage = props.wrongCode || props.codeError ? (props.codeError ?? null) : null
  const inCode = state === 'code' || state === 'email on file'

  return (
    <section aria-labelledby="checkout-contact" data-checkout-section="contact" data-state={state} className="flex flex-col gap-16">
      <div className="flex items-center justify-between gap-16">
        <SectionTitle id="checkout-contact">{COPY.contact}</SectionTitle>
        {aside}
      </div>
      <div className="flex flex-col gap-12">
        {state === 'email on file' ? (
          <p id={onFileId} className="text-copy-12 text-text-primary">
            {COPY.emailOnFile}
          </p>
        ) : null}
        {inCode ? (
          <>
            <div className="flex flex-col gap-8">
              {/* W90d8 (WQ191): the first field is where Pay and the notice above it take someone who owes the code; the
                  words above say why it is asked, read as a screen reader enters the fields. */}
              <CodeInput
                label={COPY.code}
                value={props.code}
                onValue={props.onCode}
                invalid={props.wrongCode ?? false}
                id={fieldIdOf('contact.code')}
                {...(state === 'email on file' ? { about: onFileId } : {})}
                {...(codeMessage ? { describedBy: messageId } : {})}
              />
              <div aria-live="assertive" className="empty:hidden">
                {codeMessage ? (
                  <p id={messageId} className="text-copy-12 text-text-error">
                    {codeMessage}
                  </p>
                ) : null}
              </div>
            </div>
            <SentRow email={email} onChangeEmail={props.onChangeEmail} onResend={props.onResend} resent={props.resent ?? false} busy={busy} />
          </>
        ) : state === 'guest' ? (
          <form onSubmit={submit} noValidate>
            <TextInput
              label={COPY.email}
              type="email"
              autoComplete="email"
              inputMode="email"
              maxLength={320}
              icon="info"
              iconNote={INFO_NOTES.email}
              value={email}
              onValue={onEmail}
              onBlur={() => onEmailDone(false)}
              error={emailError}
              id={fieldIdOf('contact.email')}
              aria-busy={busy === 'email' || undefined}
            />
            <BusyNote busy={busy === 'email'} words={COPY.checkingEmail} />
          </form>
        ) : (
          <form onSubmit={submit} noValidate>
            <InputWithSubmit
              label={COPY.email}
              submitLabel={state === 'login' ? COPY.sendCode : COPY.emailContinue}
              type="email"
              autoComplete="email"
              inputMode="email"
              maxLength={320}
              value={email}
              onValue={onEmail}
              error={emailError}
              sending={busy === 'email' || busy === 'send'}
              sendingWords={busy === 'send' ? COPY.sendingCode : COPY.checkingEmail}
              // W90d8 follow-up: the notice's email line links here too (until now only the guest state's field had the id).
              id={fieldIdOf('contact.email')}
            />
          </form>
        )}
        {(state === 'guest' || state === 'if membership in bag') && buyer ? <BuyerFields buyer={buyer} /> : null}
        {props.security}
        <Checkbox checked={emailNews} onChange={onEmailNews}>
          {COPY.emailNews}
        </Checkbox>
      </div>
    </section>
  )
}
