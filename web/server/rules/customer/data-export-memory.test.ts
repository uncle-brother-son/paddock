import { describe, expect, it } from 'vitest'
import { askInWorkerd } from '@/server/rules/testing/in-workerd'

// Brief W92o3 (the W92o review's S6): Download my data for a customer with a long history, in Cloudflare's own runtime with
// a limit on its memory. A Worker has 128 MB for everything it holds. The copy of 1,500 visits took more: its files were put
// into the email a letter at a time, and the one to read had its styles written out on every line. The Worker stopped part
// way, every five minutes, for good. Node's tests have no limit, so none showed it.

const ENTRY = 'server/rules/testing/data-export-entry.ts'
const ask = (megabytes: number) => askInWorkerd(ENTRY, '/?visits=3500', megabytes)

describe('W92o3 (S6): the copy of their data, in Cloudflare’s runtime', () => {
  it('3,500 visits are made and sent in half of what a Worker has', async () => {
    const { answer, log } = await ask(64)
    expect(log).not.toMatch(/out of memory/i)
    expect(JSON.parse(answer ?? 'null')).toEqual({ outcome: 'sent', megabytes: 9 })
  }, 60_000)

  it('and the limit is a real one: they are not in 24 MB', async () => {
    const { answer, log } = await ask(24)
    expect(answer).toBeNull()
    expect(log).toMatch(/out of memory/i)
  }, 60_000)
})
