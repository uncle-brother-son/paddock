// W92j: one email address or two, as the Worker has it (its record's rule: trimmed, in any case). On its own, with
// nothing imported: the frame asks it on every page (lib/sign-in/who.ts), and Change email's popup
// (lib/account/email-change.ts). It decides nothing about who the customer is: the Worker does.

/** Nothing is never the same as anything. */
export const sameAddress = (a: string | null | undefined, b: string | null | undefined): boolean =>
  typeof a === 'string' && typeof b === 'string' && a.trim() !== '' && a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * L-A16: whether a sign-in holds another address than its customer's record (a change confirmed with Supabase whose
 * record never followed: the page was closed, the sync wasn't answered, or it was confirmed somewhere else). The frame
 * then asks the Worker's link once more, which is where the Worker mends it (lib/sign-in/who.ts). Never for a
 * difference of case (the record of an imported customer keeps its capitals), nor a sign-in with no address.
 */
export const loginMovedOn = (recordEmail: string, loginEmail: string): boolean => loginEmail.trim() !== '' && !sameAddress(recordEmail, loginEmail)
