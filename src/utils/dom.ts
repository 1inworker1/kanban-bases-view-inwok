/**
 * Create a detached <div> in the given document (popout-window safe).
 *
 * Do NOT use `doc.createDiv()`: in Obsidian `createDiv` is defined on Node and
 * *appends* the new element to the receiver. On a Document that means adding a
 * second root element, which throws a HierarchyRequestError and leaves the
 * board blank.
 */
export function detachedDiv(doc: Document, cls?: string): HTMLDivElement {
	// Intentionally createElement (the lint rule suggests doc.createDiv — see above).
	const el = doc.createElement('div');
	if (cls) el.className = cls;
	return el;
}
