// W111, item 8: the cookie banner lies over every panel and can be used while one is open, so its Privacy and Cookie policy
// links can be followed there. The bag and sign-in stay open as the page changes beneath them (the booking panel and the
// menu shut by themselves), which would leave the page asked for out of sight: the banner says so, and they shut.

const listening = new Set<() => void>()

/** A panel that would stay open over the page the banner's link leads to: what shuts it. Returns the way to stop listening. */
export function onLeavingPanels(shut: () => void): () => void {
  listening.add(shut)
  return () => {
    listening.delete(shut)
  }
}

/** One of the banner's links is being followed. */
export function leavePanels(): void {
  for (const shut of listening) shut()
}
