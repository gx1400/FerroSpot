// How the setup (#127) shows the settings pages' sections. The level of a
// section's heading: `h2` on a settings page, under its `h1`; the setup draws
// the same sections under its step's `h2`, so it sets 3. A list entry's
// heading is one level deeper.
import { createContext } from 'react'

export const HeadingLevel = createContext(2)

/** Show every field's mistakes at once, not only once the field is left:
 * the setup sets it on a step it sent the user back to fix (#127). */
export const RevealMistakes = createContext(false)

