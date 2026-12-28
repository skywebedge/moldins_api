"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeEntityName = normalizeEntityName;
exports.findDuplicateName = findDuplicateName;
/**
 * Normalize entity names for duplicate detection:
 * - Case-insensitive, strips punctuation/whitespace
 * - Collapses accidental repeated letters (e.g. "Wonnder" -> "wonder"), while keeping digits intact ("60mm" !== "80mm")
 */
function normalizeEntityName(raw) {
    return (raw || '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .replace(/([a-z])\1+/g, '$1')
        .replace(/oo/g, 'u')
        .replace(/ee/g, 'i');
}
function findDuplicateName(candidate, existingList) {
    const target = normalizeEntityName(candidate);
    if (!target || target.length < 2)
        return undefined;
    return existingList.find((item) => normalizeEntityName(item.name) === target);
}
