'use client'

import { useCallback, useRef, useState } from 'react'

import type { ToastMessage } from '@/components/components/feedback/Toast'
import { useAccount } from '@/components/frame/useAccount'
import { letsKeyGo, PressKeys, type AccountWrite } from '@/lib/account/writes'
import { signedInLogin } from '@/lib/sign-in/supabase'

/** The signed-in login's token (Supabase renews one that has run out); W92f: the cancel popup's quote asks with it too. */
export const loginToken = async (): Promise<string | null> => (await signedInLogin())?.token ?? null

/**
 * What a press that didn't go through shows (Toast, Type=error): the Worker's words for a refusal (the switch off, a
 * limit reached, a mobile it can't take...), or the page's own when there was no answer (`noAnswer`). A form shows a
 * refusal that names one of its fields under that field instead.
 */
export function failedToast(result: AccountWrite<unknown>, noAnswer: string): ToastMessage {
  return { tone: 'error', words: result.kind === 'refused' ? result.message : noAnswer }
}

/**
 * W92e: a page's presses that change something (Save details, Save preferences, Resend waiver email...), each with its
 * press key (lib/account/writes.ts, `PressKeys`): `send(press, sent, write)` sends `sent` (what the press sends, to
 * tell the same press from a new one) under the key for `press`, with the signed-in customer's login. One press at a
 * time: `busy` names the one on its way, and `send` does nothing while one is (its answer is `null`), so W92e2: the
 * page shows its other presses unavailable meanwhile (`othersBusy`: a Button disabled, a PressLink `unavailable`), and
 * none is lost unseen. A login the Worker won't take makes the frame ask again who is signed in (AccountShell then asks
 * them to sign in), as a read does. W92o: not on Close my account (`asksWho: false`), whose own press can leave the login
 * no customer's: that page says what it means first, and asks the frame itself.
 */
export function useAccountPress(
  token: () => Promise<string | null> = loginToken,
  { asksWho = true }: { asksWho?: boolean } = {}
): {
  busy: string | null
  /** W92e2: whether another of the page's presses (not `press`) is on its way: `press` can't be sent until it is done. */
  othersBusy: (press: string) => boolean
  send: <Answer>(press: string, sent: unknown, write: (login: string, key: string) => Promise<AccountWrite<Answer>>) => Promise<AccountWrite<Answer> | null>
} {
  const account = useAccount()
  const keys = useRef<PressKeys | null>(null)
  const working = useRef(false)
  const [busy, setBusy] = useState<string | null>(null)

  const send = useCallback(
    async <Answer>(press: string, sent: unknown, write: (login: string, key: string) => Promise<AccountWrite<Answer>>): Promise<AccountWrite<Answer> | null> => {
      if (working.current) return null
      working.current = true
      setBusy(press)
      try {
        keys.current ??= new PressKeys()
        const login = await token().catch(() => null)
        const result: AccountWrite<Answer> = login ? await write(login, keys.current.keyFor(press, JSON.stringify(sent))) : { kind: 'signed_out' }
        if (letsKeyGo(result)) keys.current.answered(press)
        if (result.kind === 'signed_out' && asksWho) void account.check()
        return result
      } finally {
        working.current = false
        setBusy(null)
      }
    },
    [account, asksWho, token]
  )

  const othersBusy = useCallback((press: string) => busy !== null && busy !== press, [busy])

  return { busy, othersBusy, send }
}
