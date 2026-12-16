// W107 (WQ328): the room a header that stays on screen takes at the top of the window, measured once, by the header itself
// (components/frame/Header.tsx), for everything that sticks beneath it. It is a variable on <html>, 0px in app/globals.css
// and whenever the header slides away as the page is scrolled, so a stylesheet can say "under the header, if it stays":
// `top-(--header-room)`. A module that works out its own places in a script asks `headerRoom()`.

const HEADER_ROOM = '--header-room'

/** Sent to the window when the room has changed, for a script that has measured with the old one. */
export const HEADER_ROOM_EVENT = 'paddock:header-room'

/** The header says how tall it is, or (null) that it does not stay. */
export function setHeaderRoom(height: number | null): void {
  const { style } = document.documentElement
  const room = height === null ? '' : `${height}px`
  if (style.getPropertyValue(HEADER_ROOM) === room) return
  if (height === null) style.removeProperty(HEADER_ROOM)
  else style.setProperty(HEADER_ROOM, room)
  window.dispatchEvent(new Event(HEADER_ROOM_EVENT))
}

/** The room in pixels: 0 when the header slides away. */
export const headerRoom = (): number => Number.parseFloat(document.documentElement.style.getPropertyValue(HEADER_ROOM)) || 0
