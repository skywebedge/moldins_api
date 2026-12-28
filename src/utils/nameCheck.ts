/**
 * Normalize entity names for duplicate detection:
 * - Case-insensitive, strips punctuation/whitespace
 * - Collapses accidental repeated letters (e.g. "Wonnder" -> "wonder"), while keeping digits intact ("60mm" !== "80mm")
 */
export function normalizeEntityName(raw: string): string {
  return (raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/([a-z])\1+/g, '$1')
    .replace(/oo/g, 'u')
    .replace(/ee/g, 'i');
}

export function findDuplicateName<T extends { name: string }>(
  candidate: string,
  existingList: T[]
): T | undefined {
  const target = normalizeEntityName(candidate);
  if (!target || target.length < 2) return undefined;
  return existingList.find((item) => normalizeEntityName(item.name) === target);
}
