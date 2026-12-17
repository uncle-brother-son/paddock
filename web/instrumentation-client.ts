import { config } from 'zod/v4/core'

// Next runs this file in the browser before the site's own code (W111, item 3). Zod, which reads the Worker's answers,
// would otherwise try once a page to make code from text, to see whether it may. The content security policy refuses it
// (lib/security/headers.ts), and the browser reports it, though nothing is broken: told not to, Zod checks the slower
// way it would have fallen back to. lib/security/no-eval.test.ts holds it.
config({ jitless: true })
