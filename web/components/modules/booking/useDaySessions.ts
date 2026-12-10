'use client'

import { useCallback, useEffect, useState } from 'react'

import type { BookReads, DaySessions } from '@/lib/book/api'

import type { DayRead } from './BookSessions'

/**
 * A day's sessions, as the booking panel reads them (W77; W92m: taken out of BookingPanel.tsx, so that the account's
 * Move panel reads them the same way): each time a day is chosen, and each time it is asked for again (`again`: Book
 * refused, a step come back to; spaces are never held), when what it showed stays until the new answer. `mostPeople` is
 * the last read day's, so the line that says it stands from one day to the next.
 */
export function useDaySessions(reads: BookReads, day: string | null): { sessions: DayRead; mostPeople: DaySessions['mostPeople'] | null; again: () => void } {
  const [read, setRead] = useState<{ day: string; sessions: DaySessions | null } | null>(null)
  const [turn, setTurn] = useState(0)
  const [mostPeople, setMostPeople] = useState<DaySessions['mostPeople'] | null>(null)

  useEffect(() => {
    if (!day) return
    const stop = new AbortController()
    void reads.sessions(day, stop.signal).then((sessions) => {
      if (stop.signal.aborted) return
      setRead({ day, sessions })
      if (sessions) setMostPeople(sessions.mostPeople)
    })
    return () => stop.abort()
  }, [reads, day, turn])

  const again = useCallback(() => setTurn((now) => now + 1), [])
  return { sessions: !day || !read || read.day !== day ? 'loading' : (read.sessions ?? 'failed'), mostPeople, again }
}
