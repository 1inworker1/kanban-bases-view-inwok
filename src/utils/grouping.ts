import { ListValue, type BasesEntry } from 'obsidian';
import { UNCATEGORIZED_LABEL } from '../constants.ts';

/**
 * Ensures a group exists in the map, creating it if necessary
 * @param grouped - The map of groups
 * @param key - The key to ensure exists
 * @returns The array for the specified key
 */
export function ensureGroupExists(grouped: Map<string, BasesEntry[]>, key: string): BasesEntry[] {
	if (!grouped.has(key)) {
		grouped.set(key, []);
	}
	const group = grouped.get(key);
	if (!group) {
		// This should never happen, but TypeScript needs the check
		const newGroup: BasesEntry[] = [];
		grouped.set(key, newGroup);
		return newGroup;
	}
	return group;
}

/**
 * Normalizes a property value to a string, using Uncategorized for empty values
 * @param value - The property value to normalize (typically a Value object from Obsidian Bases)
 * @returns Normalized string value
 */
export type PropertyValue = string | number | boolean | { toString(): string } | null | undefined;

function isPropertyValue(value: unknown): value is PropertyValue {
	if (value === null || value === undefined) return true;
	if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return true;
	return typeof value === 'object' && 'toString' in value && typeof value.toString === 'function';
}

export function normalizePropertyValue(value: PropertyValue | PropertyValue[]): string {
	if (value === null || value === undefined) return UNCATEGORIZED_LABEL;

	if (typeof value === 'object') {
		const stringValue = value.toString().trim();
		return stringValue === '' || stringValue === 'null' ? UNCATEGORIZED_LABEL : stringValue;
	}

	const stringValue = typeof value === 'string' ? value : String(value);
	const trimmed = stringValue.trim();
	return trimmed === '' || trimmed === 'null' ? UNCATEGORIZED_LABEL : trimmed;
}

export function getPropertyGroupValues(value: PropertyValue | PropertyValue[], multiValueGrouping: boolean): string[] {
	if (!multiValueGrouping) return [normalizePropertyValue(value)];

	let items: PropertyValue[];
	if (value instanceof ListValue) {
		items = Array.from({ length: value.length() }, (_, index) => value.get(index));
	} else if (Array.isArray(value)) {
		items = value;
	} else {
		return [normalizePropertyValue(value)];
	}

	if (items.length === 0) return [UNCATEGORIZED_LABEL];
	return [...new Set(items.map((item) => normalizePropertyValue(item)))];
}

export function moveMultiValueFrontmatter(
	values: unknown[],
	oldValue: string,
	newValue: string | number | boolean,
): PropertyValue[] {
	const next: PropertyValue[] = [];
	for (const item of values) {
		if (!isPropertyValue(item)) continue;
		const normalized = normalizePropertyValue(item);
		const replacement = normalized === oldValue ? newValue : normalized;
		if (replacement === '' || next.some((existing) => normalizePropertyValue(existing) === String(replacement))) continue;
		next.push(normalized === oldValue ? newValue : item);
	}
	return next;
}
