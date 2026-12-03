// Resource categories are school configuration, so colours are not tied to names. Categories
// take colour slots in the order the server lists them, and the slots are ordered so that
// neighbours differ clearly (orange, green, blue, purple, …): the old per-id hash gave two of
// the four demo categories the same purple. The category text stays the main signal.
//
// The tone is a pure function of the category and the current category list, so every page
// that passes the same list draws the same colour, and an empty list falls back cleanly.
const slots = ['var(--c-orange)', 'var(--c-green)', 'var(--c-blue)', 'var(--c-purple)', 'var(--c-pink)', 'var(--c-cyan)', 'var(--c-indigo)', 'var(--c-flame)'] as const
export const neutralTone = 'var(--c-gray)'

/** The tone of one category: its slot in `order` when listed, else a stable slot from its id, gray when absent. */
export function categoryTone(id: string | undefined, order: readonly string[]): string {
  if (!id) return neutralTone
  const index = order.indexOf(id)
  if (index >= 0) return slots[index % slots.length]!
  let sum = 0
  for (const char of id) sum = (sum * 31 + char.codePointAt(0)!) >>> 0
  return slots[sum % slots.length]!
}
