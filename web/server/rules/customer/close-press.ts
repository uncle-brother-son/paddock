// Brief W92o: what the presses of Close my account and Download my data share: their one transaction, and how a press the
// database rolled back, or a sign-in that is no longer the customer's, is answered.
import 'server-only'
import { DbCommitUnknownError, DbError, inOpenTransaction, isDeadlock, postgresRefusal, type Db, type Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { ACCOUNT_CLOSE_WORDS, closeRefusal } from './close-words'

/**
 * The sign-in is not this customer's any more: another press closed the account while this one waited for the customer's
 * lock. Answered as the route answers a sign-in with no customer (auth/customer.ts), which the page reads as closed.
 */
export const notLinked = (): ApiError => new ApiError('CUSTOMER_NOT_LINKED', 'This sign-in is not linked to a customer yet.')

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

const isDatabase = (err: unknown): boolean => err instanceof DbError || postgresRefusal(err) !== null
const nothingChanged = (err: unknown): ApiError =>
  closeRefusal('CONFLICT', 'try_again', ACCOUNT_CLOSE_WORDS.tryAgain, { logDetail: `The press was rolled back, or never started; nothing changed. ${explain(err)}` })

/**
 * A press's transaction, as the account's other saves run theirs (account-details.ts, email-change.ts): once more after
 * a deadlock (all of it was rolled back), and a database failure that rolled it back is a definite refusal (`try_again`,
 * nothing changed), so the page's next press has a new key. Only a COMMIT with no answer may have changed something: that
 * one stays as it is (INTERNAL, not kept against the key), and the same press again finds out. In a transaction this
 * didn't open, the failure is the caller's.
 */
export async function inCloseTransaction<T>(db: Db, work: (tx: Tx) => Promise<T>): Promise<T> {
  if (inOpenTransaction(db)) return db.transaction(work)
  try {
    try {
      return await db.transaction(work)
    } catch (err) {
      if (!isDeadlock(err)) throw err
      return await db.transaction(work)
    }
  } catch (err) {
    if (err instanceof ApiError || err instanceof DbCommitUnknownError || !isDatabase(err)) throw err
    throw nothingChanged(err)
  }
}

/** What a press reads before its transaction: any database failure there leaves nothing changed, its own answer lost too. */
export async function beforeWriting<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (err) {
    if (err instanceof ApiError || !isDatabase(err)) throw err
    throw nothingChanged(err)
  }
}
