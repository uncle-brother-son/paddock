// Brief W123 (WQ417, WQ425): what a session is called wherever it is shown or sent: its type's name, and its label when it has
// one ("Contrast Therapy - Women Only"; migration 058). A name only: prices, credits, passes and reports go by the type.
import 'server-only'

/** `session` and `type` are the statement's aliases for a sessions row and its service_types row. Null with neither (a LEFT JOIN). */
export const sessionNameSql = (session: string, type: string): string => `(${type}.name || COALESCE(' - ' || ${session}.label, ''))`

/** The same for the aliases nearly every read uses. */
export const SESSION_NAME_SQL = sessionNameSql('s', 'st')
