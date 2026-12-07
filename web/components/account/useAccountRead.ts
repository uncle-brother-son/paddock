'use client'

import { useEffect, useState } from 'react'

import { useAccount } from '@/components/frame/useAccount'
import type { AccountRead } from '@/lib/account/api'
import { asksForPictures, NO_PICTURES, type AskPictures, type OrderPictures, type OrderPicturesAsk } from '@/lib/confirmation/pictures'
import { signedInLogin } from '@/lib/sign-in/supabase'

const loginToken = async (): Promise<string | null> => (await signedInLogin())?.token ?? null

/**
 * What an account page knows of its read (W92a):
 * - `loading`: not asked yet, or being asked;
 * - `answer`: the Worker's answer;
 * - `not_found`: no such booking for this customer, in the Worker's words (or none);
 * - `fault`: no answer the page can read (or a login the Worker no longer takes, while the frame asks again who is
 *   signed in).
 */
export type AccountReadState<Answer> = { status: 'loading' } | { status: 'answer'; answer: Answer } | { status: 'not_found'; message: string | null } | { status: 'fault' }

/**
 * Reads one of the account's pages with the signed-in customer's login. AccountShell draws a page only for a signed-in
 * customer, so it is asked once that is known, and again when the sign-in changes, when `key` changes (another booking)
 * and when `retry` is called. `token`: the login's token, asked for when it is needed (Supabase renews one that has run
 * out); a story gives its own. W92f: `refresh` reads it again with the page left as it is until the answer comes (a
 * booking just cancelled), where `retry` shows it being read.
 */
export function useAccountRead<Answer>(
  ask: (login: string) => Promise<AccountRead<Answer>>,
  key: string,
  token: () => Promise<string | null> = loginToken
): { state: AccountReadState<Answer>; retry: () => void; refresh: () => void } {
  const account = useAccount()
  const who = account.state.status === 'signed_in' ? account.state.me.email : null
  const [state, setState] = useState<AccountReadState<Answer>>({ status: 'loading' })
  const [turn, setTurn] = useState(0)

  useEffect(() => {
    if (who === null) return
    let stopped = false
    void (async () => {
      const login = await token().catch(() => null)
      const read: AccountRead<Answer> = login ? await ask(login) : { kind: 'signed_out' }
      if (stopped) return
      if (read.kind === 'answer') return setState({ status: 'answer', answer: read.answer })
      if (read.kind === 'not_found') return setState({ status: 'not_found', message: read.message })
      // A login the Worker won't take: the frame asks again who is signed in (AccountShell then asks them to sign in).
      if (read.kind === 'signed_out') void account.check()
      setState({ status: 'fault' })
    })()
    return () => {
      stopped = true
    }
    // The read and the token are the page's own for its whole life (a story's are made once); `key` names what is read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [who, key, turn])

  return {
    state,
    retry: () => {
      setState({ status: 'loading' })
      setTurn((now) => now + 1)
    },
    refresh: () => setTurn((now) => now + 1),
  }
}

/**
 * The cards' pictures, asked once the page knows which (W90d4, WQ183: a session's is its session type's first Sanity
 * picture; an event's its own). None, or no answer, is the plain box: a picture never holds a page up or fails it.
 */
export function useCardPictures(ask: OrderPicturesAsk | null, askPictures: AskPictures): OrderPictures {
  const [pictures, setPictures] = useState<OrderPictures>(NO_PICTURES)
  const asked = ask && asksForPictures(ask) ? JSON.stringify(ask) : null
  useEffect(() => {
    if (asked === null) return
    let stopped = false
    askPictures(JSON.parse(asked) as OrderPicturesAsk)
      .then((answer) => {
        if (!stopped) setPictures(answer)
      })
      .catch(() => undefined)
    return () => {
      stopped = true
    }
  }, [asked, askPictures])
  return pictures
}
