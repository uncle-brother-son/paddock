'use client'

import { useEffect, useRef, useState } from 'react'

import type { AnalyticsItem } from '@/lib/analytics/events'
import { track } from '@/lib/analytics/ga'
import { journeyOf, type ListedCard } from '@/lib/analytics/items'

import { useTrackOnce } from './useTracked'

type ListSeenProps = {
  /** The list as reports name it: "Shop", "Upcoming events". */
  name: string
  /** Its cards in order, each with where its link goes (none for a card that isn't a link). */
  cards: readonly ListedCard[]
}

/**
 * W106: tells Google Analytics of a list of things to buy (`view_item_list`, once it comes into the window) and of a card
 * followed from it (`select_item`). It draws nothing: put it inside the list's own section, whose edges it watches.
 */
export function ListSeen({ name, cards }: ListSeenProps) {
  const here = useRef<HTMLTemplateElement>(null)
  const [seen, setSeen] = useState(false)
  const items = cards.map(({ item }, index): AnalyticsItem => ({ ...item, item_list_name: name, index: index + 1 }))
  const journey = journeyOf(items)

  useEffect(() => {
    const list = here.current?.parentElement
    if (!list) return
    const watch = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      setSeen(true)
      watch.disconnect()
    })
    watch.observe(list)
    return () => watch.disconnect()
  }, [])

  useTrackOnce(seen && items.length > 0 ? items.map((item) => item.item_id).join(' ') : null, (to) => track('view_item_list', { item_list_name: name, items, journey }, to))

  const latest = useRef<(href: string) => void>(() => undefined)
  useEffect(() => {
    latest.current = (href) => {
      const index = cards.findIndex((card) => card.href === href)
      const item = items[index]
      if (item) track('select_item', { item_list_name: name, items: [item], journey: journeyOf([item]) })
    }
  })
  useEffect(() => {
    const list = here.current?.parentElement
    if (!list) return
    const pressed = (event: MouseEvent) => {
      const href = event.target instanceof Element ? event.target.closest('a[href]')?.getAttribute('href') : null
      if (href) latest.current(href)
    }
    list.addEventListener('click', pressed, true)
    return () => list.removeEventListener('click', pressed, true)
  }, [])

  return <template ref={here} />
}
