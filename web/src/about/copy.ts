// Copy for the About page's version text (#259) and Program your radio (#439).

/** Copy `text` to the clipboard. `navigator.clipboard` needs HTTPS or
 * localhost; over plain HTTP on the LAN the older `execCommand` still works. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (window.isSecureContext && navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Refused: try the old way.
  }
  // Selecting the text moves the focus: give it back (in a sheet, to its Copy button).
  const before = document.activeElement
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.className = 'copy-buffer'
  document.body.append(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  area.remove()
  if (before instanceof HTMLElement) before.focus()
  return ok
}
