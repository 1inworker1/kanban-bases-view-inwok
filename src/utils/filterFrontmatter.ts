type Frontmatter = Record<string, unknown>;

function parseLiteral(raw: string): string | number | boolean | undefined {
	const value = raw.trim();
	if (value === 'true') return true;
	if (value === 'false') return false;
	if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(value)) return Number(value);
	if (value.startsWith('"') && value.endsWith('"')) {
		try {
			const parsed: unknown = JSON.parse(value);
			return typeof parsed === 'string' ? parsed : undefined;
		} catch {
			return undefined;
		}
	}
	if (value.startsWith("'") && value.endsWith("'")) {
		return value.slice(1, -1).replace(/\\(['\\])/g, '$1');
	}
	return undefined;
}

function splitArguments(raw: string): string[] | null {
	const args: string[] = [];
	let quote: '"' | "'" | null = null;
	let escaped = false;
	let start = 0;

	for (let index = 0; index < raw.length; index++) {
		const char = raw[index];
		if (escaped) {
			escaped = false;
			continue;
		}
		if (char === '\\' && quote) {
			escaped = true;
			continue;
		}
		if (quote) {
			if (char === quote) quote = null;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
		} else if (char === ',') {
			args.push(raw.slice(start, index));
			start = index + 1;
		}
	}

	if (quote) return null;
	args.push(raw.slice(start));
	return args;
}

function getPropertyName(raw: string): string | null {
	let value = raw.trim();
	const listMatch = value.match(/^list\s*\((.*)\)$/);
	if (listMatch) value = listMatch[1].trim();

	const bracketMatch = value.match(/^note\s*\[\s*(["'])(.*?)\1\s*\]$/);
	if (bracketMatch) return bracketMatch[2] || null;
	const dotMatch = value.match(/^note\.([\p{L}\p{N}_-]+)$/u);
	if (dotMatch) return dotMatch[1];
	if (/^[\p{L}\p{N}_][\p{L}\p{N}_ -]*$/u.test(value)) return value;
	return null;
}

function getEqualityFrontmatter(expression: string): Frontmatter | null {
	const match = expression.match(/^(.+?)\s*==\s*(.+)$/);
	if (!match) return null;
	const propertyName = getPropertyName(match[1]);
	const value = parseLiteral(match[2]);
	return propertyName && value !== undefined ? { [propertyName]: value } : null;
}

function getContainsFrontmatter(expression: string): Frontmatter | null {
	const match = expression.match(/^(.+?)\s*\.\s*(contains|containsAny)\s*\((.*)\)$/);
	if (!match) return null;
	const propertyName = getPropertyName(match[1]);
	if (!propertyName) return null;
	const args = splitArguments(match[3]);
	if (!args) return null;
	const values = args.map(parseLiteral).filter((value): value is string | number | boolean => value !== undefined);
	if (values.length !== args.length || values.length === 0) return null;
	if (match[2] === 'contains' && values.length !== 1) return null;
	return { [propertyName]: values[0] };
}

function splitBooleanExpression(raw: string, operator: '&&' | '||'): string[] | null {
	const parts: string[] = [];
	let quote: '"' | "'" | null = null;
	let escaped = false;
	let depth = 0;
	let start = 0;

	for (let index = 0; index < raw.length; index++) {
		const char = raw[index];
		if (escaped) {
			escaped = false;
			continue;
		}
		if (char === '\\' && quote) {
			escaped = true;
			continue;
		}
		if (quote) {
			if (char === quote) quote = null;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
		} else if (char === '(') {
			depth++;
		} else if (char === ')') {
			depth--;
		} else if (depth === 0 && raw.startsWith(operator, index)) {
			parts.push(raw.slice(start, index));
			start = index + operator.length;
			index += operator.length - 1;
		}
	}

	if (parts.length === 0) return null;
	parts.push(raw.slice(start));
	return parts;
}

function getExpressionFrontmatter(expression: string): Frontmatter | null {
	const orBranches = splitBooleanExpression(expression, '||');
	if (orBranches) {
		for (const branch of orBranches) {
			const frontmatter = getExpressionFrontmatter(branch.trim());
			if (frontmatter && Object.keys(frontmatter).length > 0) return frontmatter;
		}
		return null;
	}

	const andConditions = splitBooleanExpression(expression, '&&');
	if (andConditions) {
		const frontmatter: Frontmatter = {};
		for (const condition of andConditions) {
			const values = getExpressionFrontmatter(condition.trim());
			if (values && !mergeFrontmatter(frontmatter, values)) return null;
		}
		return frontmatter;
	}

	return getEqualityFrontmatter(expression) ?? getContainsFrontmatter(expression);
}

function mergeFrontmatter(target: Frontmatter, source: Frontmatter): boolean {
	for (const [key, value] of Object.entries(source)) {
		if (key in target && !Object.is(target[key], value)) return false;
		Object.assign(target, { [key]: value });
	}
	return true;
}

function collectFrontmatter(filters: unknown): Frontmatter | null {
	if (typeof filters === 'string') return getExpressionFrontmatter(filters.trim());
	if (Array.isArray(filters)) return collectFrontmatter({ and: filters });
	if (typeof filters !== 'object' || filters === null) return null;

	if ('or' in filters && Array.isArray(filters.or)) {
		for (const branch of filters.or) {
			const frontmatter = collectFrontmatter(branch);
			if (frontmatter && Object.keys(frontmatter).length > 0) return frontmatter;
		}
		return null;
	}
	if ('and' in filters && Array.isArray(filters.and)) {
		const frontmatter: Frontmatter = {};
		for (const condition of filters.and) {
			const values = collectFrontmatter(condition);
			if (values && !mergeFrontmatter(frontmatter, values)) return null;
		}
		return frontmatter;
	}
	return null;
}

export function getFrontmatterFromFilters(filters: unknown): Frontmatter {
	return collectFrontmatter(filters) ?? {};
}
