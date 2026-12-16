'use client'

import { useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useId, useRef, useState, type FormEvent } from 'react'

import { Icon } from '@/components/brand/Icon'
import { Grid } from '@/components/layout/Grid'
import { useTurnstile } from '@/components/modules/checkout/useTurnstile'
import { Button } from '@/components/ui/buttons/Button'
import { TextArea, TextInput } from '@/components/ui/form-controls/Field'
import { Select } from '@/components/ui/form-controls/Select'
import { SiteLink } from '@/components/ui/SiteLink'
import { BusyNote } from '@/components/ui/Spinner'
import { TextLink } from '@/components/ui/TextLink'
import { CONTACT_LIMITS } from '@/contracts/contact'
import { track } from '@/lib/analytics/ga'
import { journeyOfSubject } from '@/lib/analytics/page'
import {
  CONTACT_COPY as COPY,
  contactErrors,
  contactMessage,
  failedWords,
  firstNameOf,
  NEEDED_FIELDS,
  NO_CONTACT_FIELDS,
  sendContactMessage,
  sentWords,
  type ContactFields,
  type NeededField,
  type SendContactMessage,
} from '@/lib/contact/form'
import type { ContactInfo } from '@/lib/contact/info'
import { CONTACT_SUBJECT_PARAM, contactSubjectFrom, CONTACT_SUBJECTS, type ContactSubject } from '@/lib/contact/subjects'
import type { SectionSettings } from '@/lib/modules/section'
import { newPressKey } from '@/lib/press-key'

import { ModuleSection } from './ModuleSection'

const SUBJECT_OPTIONS = CONTACT_SUBJECTS.map(({ id, label }) => ({ value: id, label }))

type ContactFormProps = ContactInfo &
  Partial<SectionSettings> & {
    /** The press (lib/contact/form.ts), or a story's own answers. */
    send?: SendContactMessage
    /** Turnstile's token for a press (null: the check didn't pass), or a story's own; left out, its widget is asked. */
    askToken?: () => Promise<string | null>
  }

/**
 * ContactForm (brief W102; Figma's Contact page, "Page": 1454:60530 in 1340:37535, 1340:37538 on a phone): the form, and
 * 120px under it the club's email, phone and address. From 768px both are nine of the grid's 24 columns, from the
 * thirteenth; below, all six. There is no room above (the PageHeader over it has its own), and 240px beneath (160).
 *
 * Figma draws the form empty. Its other states are the brief's, made of what the site has: the fields' own error look, the
 * button's ring while it sends with the fields held as they are, the message over the button when it didn't go, and
 * once it has gone the thanks in the form's place, where the focus goes.
 */
export function ContactForm({ email, phone, address, theme = null, sectionId = null, send = sendContactMessage, askToken }: ContactFormProps) {
  return (
    <ModuleSection module="contact-form" theme={theme} sectionId={sectionId} aria-label={COPY.region} className="pb-160 md:pb-240">
      <Grid>
        <div className="col-span-full flex flex-col gap-120 md:col-span-9 md:col-start-13">
          <Form clubEmail={email} clubPhone={phone} send={send} askToken={askToken} />
          {email || phone || address ? <Info email={email} phone={phone} address={address} /> : null}
        </div>
      </Grid>
    </ModuleSection>
  )
}

/** Figma "Info" (1497:35560): three Link 14s, 24px apart; the address on its two lines, the arrow at the end of the last. */
function Info({ email, phone, address }: ContactInfo) {
  return (
    <div data-contact="info" className="flex flex-col items-start gap-24">
      {email ? (
        <TextLink href={`mailto:${email}`} className="block max-w-full [overflow-wrap:anywhere]">
          {email}
        </TextLink>
      ) : null}
      {phone ? (
        <TextLink href={phone.href} className="block">
          {phone.text}
        </TextLink>
      ) : null}
      {address ? (
        <div className="flex items-end gap-4 text-text-muted-primary">
          <TextLink href={address.href} newTab className="block">
            {address.lines.map((line, index) => (
              // The words are one address for a screen reader: each line after the first starts with a space.
              <span key={index} className={`block ${index > 0 ? 'mt-4' : ''}`}>
                {index > 0 ? ' ' : ''}
                {line}
              </span>
            ))}
          </TextLink>
          <Icon name="arrow" className="-rotate-45" />
        </div>
      ) : null}
    </div>
  )
}

/**
 * The subject the page's address asks for (/contact?subject=exclusive-hire: lib/sanity/links.ts), picked as the page opens
 * and again if a link followed on the page itself asks for another. One the form doesn't have picks nothing. It is read
 * in the browser (hence the Suspense round it), so the page is one kept page whatever its address asks.
 */
function SubjectFromLink({ onSubject }: { onSubject: (subject: ContactSubject) => void }) {
  const asked = contactSubjectFrom(useSearchParams().get(CONTACT_SUBJECT_PARAM))
  const pick = useRef(onSubject)
  useEffect(() => {
    if (asked) pick.current(asked)
  }, [asked])
  return null
}

/** A link in the middle of the form's own words: the words' colour, underlined. */
function WordsLink({ href, children }: { href: string; children: string }) {
  return (
    <SiteLink href={href} className="underline">
      {children}
    </SiteLink>
  )
}

type FormProps = { clubEmail: string | null; clubPhone: ContactInfo['phone']; send: SendContactMessage; askToken: ContactFormProps['askToken'] | undefined }

function Form({ clubEmail, clubPhone, send, askToken }: FormProps) {
  const [fields, setFields] = useState<ContactFields>(NO_CONTACT_FIELDS)
  /** Send has been pressed on a form with something wrong: what is wrong shows from then on, and goes as it is put right. */
  const [tried, setTried] = useState(false)
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  /** Who the thanks is to, once the message is saved. */
  const [sentTo, setSentTo] = useState<{ firstName: string; email: string } | null>(null)

  const turnstile = useTurnstile('contact')
  const busy = useRef(false)
  /** The last press and what it sent: kept after no answer, so the same message sent again is still one message. */
  const press = useRef<{ key: string; sent: string } | null>(null)
  const name = useRef<HTMLInputElement>(null)
  const email = useRef<HTMLInputElement>(null)
  const subject = useRef<HTMLSelectElement>(null)
  const message = useRef<HTMLTextAreaElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const thanks = useRef<HTMLHeadingElement>(null)
  const replyId = useId()

  const change = (changed: Partial<ContactFields>) => setFields((now) => ({ ...now, ...changed }))
  const errors = tried ? contactErrors(fields) : {}

  /** Turnstile's token, then the press. Nothing is sent without a token. */
  async function deliver(): Promise<boolean> {
    const body = contactMessage(fields)
    const sent = JSON.stringify(body)
    const token = await (askToken ?? turnstile.token)()
    if (token === null) return false
    const key = press.current?.sent === sent ? press.current.key : newPressKey()
    press.current = { key, sent }
    const answer = await send(body, { key, turnstile: token })
    if (answer !== 'no_answer') press.current = null
    return answer === 'sent'
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy.current) return
    setFailed(false)
    const wrong = contactErrors(fields)
    const first = NEEDED_FIELDS.find((field) => wrong[field])
    if (first) {
      setTried(true)
      const places: Record<NeededField, HTMLElement | null> = { name: name.current, email: email.current, subject: subject.current, message: message.current }
      // Once its words are drawn, so a screen reader reads them with the field.
      requestAnimationFrame(() => places[first]?.focus())
      return
    }
    busy.current = true
    setSending(true)
    // Sent with Enter, the focus is in a field, which is about to be held: the button keeps it.
    button.current?.focus({ preventScroll: true })
    const sent = await deliver()
    busy.current = false
    setSending(false)
    if (!sent) {
      setFailed(true)
      return
    }
    // W106: what it was about, and nothing else of it.
    track('generate_lead', { subject: fields.subject, journey: journeyOfSubject(fields.subject) })
    setSentTo({ firstName: firstNameOf(fields.name), email: fields.email.trim() })
  }

  // The form has gone from under them: a screen reader starts at the thanks. An effect, so it is drawn by then.
  useEffect(() => {
    if (sentTo) thanks.current?.focus()
  }, [sentTo])

  if (sentTo) {
    const words = sentWords({ email: sentTo.email, phone: clubPhone?.text ?? null })
    return (
      <div data-contact="sent" className="flex flex-col gap-24 [overflow-wrap:anywhere]">
        {/* The room above is the header's, which comes back when the browser scrolls up to the thanks. */}
        <h2 ref={thanks} tabIndex={-1} aria-describedby={replyId} className="scroll-mt-120 text-h2 text-text-primary outline-none">
          {COPY.thanks(sentTo.firstName)}
        </h2>
        <p id={replyId} className="text-copy-14 text-text-muted-primary">
          {words.reply}
          {words.call}
          {clubPhone && words.phone ? <WordsLink href={clubPhone.href}>{words.phone}</WordsLink> : null}
          {words.end}
        </p>
      </div>
    )
  }

  const notSent = failedWords(clubEmail)
  return (
    // `post`: pressed before the page is ready, the browser sends the form itself, and must never put it in the address.
    <form data-contact="form" method="post" noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-8">
      <Suspense fallback={null}>
        <SubjectFromLink onSubject={(asked) => change({ subject: asked })} />
      </Suspense>
      <div data-contact="fields" inert={sending} className="flex flex-col gap-8">
        <TextInput ref={name} label={COPY.name} name="name" autoComplete="name" required maxLength={CONTACT_LIMITS.name} value={fields.name} onValue={(value) => change({ name: value })} error={errors.name ?? null} />
        <TextInput
          ref={email}
          label={COPY.email}
          name="email"
          type="email"
          autoComplete="email"
          required
          maxLength={CONTACT_LIMITS.email}
          value={fields.email}
          onValue={(value) => change({ email: value })}
          error={errors.email ?? null}
        />
        <TextInput label={COPY.mobile} name="mobile" type="tel" autoComplete="tel" maxLength={CONTACT_LIMITS.mobile} value={fields.mobile} onValue={(value) => change({ mobile: value })} />
        <Select ref={subject} label={COPY.subject} name="subject" required value={fields.subject} options={SUBJECT_OPTIONS} onValue={(value) => change({ subject: contactSubjectFrom(value) ?? '' })} error={errors.subject ?? null} />
        <TextInput label={COPY.orderNumber} name="orderNumber" autoComplete="off" maxLength={CONTACT_LIMITS.orderNumber} value={fields.orderNumber} onValue={(value) => change({ orderNumber: value })} />
        <TextArea ref={message} label={COPY.message} name="message" required maxLength={CONTACT_LIMITS.message} value={fields.message} onValue={(value) => change({ message: value })} error={errors.message ?? null} />
      </div>
      {turnstile.box}
      <div className="flex flex-col items-start">
        {/* Always there, so its words are read out when they come. */}
        <div role="alert">
          {failed ? (
            <p data-contact="failed" className="mt-8 mb-16 px-16 text-copy-12 text-text-error [overflow-wrap:anywhere]">
              {notSent.start}
              {notSent.email ? <WordsLink href={`mailto:${notSent.email}`}>{notSent.email}</WordsLink> : null}
              {notSent.end}
            </p>
          ) : null}
        </div>
        <Button ref={button} type="submit" loading={sending} ring>
          {COPY.send}
        </Button>
        <BusyNote busy={sending} words={COPY.sending} />
      </div>
    </form>
  )
}
