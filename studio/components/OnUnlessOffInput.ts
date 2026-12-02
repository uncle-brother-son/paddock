import type { BooleanInputProps } from 'sanity'

/**
 * A switch that is on unless it has been turned off (W90d4, WQ178: an event's "Needs the Sauna & Cold Plunge
 * Disclaimer"). A document saved before the field existed holds no value for it, which Sanity draws as an unset switch
 * that looks off. Everything that reads the field takes "no value" as on (the Worker's webhook: only `false` is off),
 * so the switch is drawn on too. Turning it off saves `false`; turning it on again saves `true`.
 */
export function OnUnlessOffInput(props: BooleanInputProps) {
  return props.renderDefault({ ...props, value: props.value !== false })
}
