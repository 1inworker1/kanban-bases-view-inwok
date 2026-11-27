import { COLOR_PALETTE, CSS_CLASSES, DATA_ATTRIBUTES } from '../constants.ts';
import { detachedDiv } from '../utils/dom.ts';

/**
 * Column color "spec" — the string stored in the Base's `columnColors`:
 *
 *   "yellow"        a theme palette color at the default strength
 *   "yellow/70"     palette color, strength 70
 *   "#3fa7d6"       any custom color (hex), default strength
 *   "#3fa7d6/30"    custom color, strength 30
 *
 * Strength (0–100, default 50) scales how strongly the column, its cards and
 * the title badge are tinted — the "transparency" of the color.
 */
export const DEFAULT_STRENGTH = 50;
const MAX_CUSTOM_COLORS = 24;

export interface ColorSpec {
	/** Palette name ("yellow") or "#rrggbb". */
	base: string;
	strength: number;
}

const HEX_RE = /^#[0-9a-f]{6}$/i;

export function parseColorSpec(spec: string | null | undefined): ColorSpec | null {
	if (!spec) return null;
	const [rawBase, rawStrength] = spec.trim().split('/');
	const base = rawBase.trim().toLowerCase();
	const known = COLOR_PALETTE.some((c) => c.name === base) || HEX_RE.test(base);
	if (!known) return null;
	const n = Number(rawStrength);
	const strength =
		rawStrength !== undefined && Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : DEFAULT_STRENGTH;
	return { base, strength };
}

export function formatColorSpec({ base, strength }: ColorSpec): string {
	return strength === DEFAULT_STRENGTH ? base : `${base}/${strength}`;
}

export function colorSpecToCss(spec: ColorSpec): string {
	return COLOR_PALETTE.find((c) => c.name === spec.base)?.cssVar ?? spec.base;
}

/**
 * Tint percentages for a strength. 50 reproduces the original look
 * (9% column, 18% card, 45% badge); 100 doubles it; 0 is neutral.
 */
export function tintMix(strength: number): { column: number; card: number; badge: number } {
	const k = strength / DEFAULT_STRENGTH;
	const r = (v: number) => Math.round(Math.min(100, v * k) * 10) / 10;
	return { column: r(9), card: r(18), badge: r(45) };
}

/** Apply a color spec (or clear it) on a column element. */
export function applyColorSpec(columnEl: HTMLElement, specStr: string | null): void {
	const spec = parseColorSpec(specStr);
	if (!spec) {
		for (const v of ['--obk-column-accent-color', '--obk-mix-column', '--obk-mix-card', '--obk-mix-badge']) {
			columnEl.style.removeProperty(v);
		}
		columnEl.removeAttribute(DATA_ATTRIBUTES.COLUMN_COLOR);
		columnEl.classList.remove(CSS_CLASSES.COLUMN_COLORED);
		return;
	}
	const mix = tintMix(spec.strength);
	columnEl.style.setProperty('--obk-column-accent-color', colorSpecToCss(spec));
	columnEl.style.setProperty('--obk-mix-column', `${mix.column}%`);
	columnEl.style.setProperty('--obk-mix-card', `${mix.card}%`);
	columnEl.style.setProperty('--obk-mix-badge', `${mix.badge}%`);
	columnEl.setAttribute(DATA_ATTRIBUTES.COLUMN_COLOR, formatColorSpec(spec));
	columnEl.classList.add(CSS_CLASSES.COLUMN_COLORED);
}

/** Resolve any CSS color (incl. theme variables) to #rrggbb for <input type=color>. */
export function cssColorToHex(doc: Document, css: string): string {
	if (HEX_RE.test(css)) return css.toLowerCase();
	const probe = detachedDiv(doc, 'obk-color-probe');
	probe.style.color = css;
	doc.body.appendChild(probe);
	const rgb = doc.defaultView?.getComputedStyle(probe).color ?? '';
	probe.remove();
	const m = rgb.match(/\d+(\.\d+)?/g);
	if (!m || m.length < 3) return '#888888';
	return `#${m
		.slice(0, 3)
		.map((v) => Math.round(Number(v)).toString(16).padStart(2, '0'))
		.join('')}`;
}

/** Shared, persisted list of the user's own colors (plugin data). */
export interface CustomPaletteStore {
	get(): string[];
	set(colors: string[]): Promise<void>;
}

export function addToPalette(colors: string[], spec: string): string[] {
	const next = [spec, ...colors.filter((c) => c !== spec)];
	return next.slice(0, MAX_CUSTOM_COLORS);
}

export interface ColorPopoverOptions {
	anchorEl: HTMLElement;
	current: string | null;
	palette: CustomPaletteStore;
	/** Live preview while picking (not persisted). */
	onPreview: (spec: string | null) => void;
	/** Commit a choice (persisted). */
	onCommit: (spec: string | null) => void;
	onClose: () => void;
}

/**
 * Color popover: theme colors, "Мои цвета" (saved custom colors), and a
 * custom section with a full color picker, hex field and a strength slider.
 * Every custom color that gets applied is remembered in "Мои цвета".
 */
export interface ColorPopoverHandle {
	el: HTMLElement;
	close: () => void;
}

export function openColorPopover(opts: ColorPopoverOptions): ColorPopoverHandle {
	const doc = opts.anchorEl.ownerDocument;
	const popover = detachedDiv(doc, CSS_CLASSES.COLUMN_COLOR_POPOVER);
	popover.addEventListener('click', (e) => e.stopPropagation());
	popover.addEventListener('mousedown', (e) => e.stopPropagation());
	popover.addEventListener('pointerdown', (e) => e.stopPropagation());

	let selected: ColorSpec | null = parseColorSpec(opts.current);
	const strengthOf = () => selected?.strength ?? DEFAULT_STRENGTH;

	const section = (title: string) => {
		const el = popover.createDiv({ cls: 'obk-color-section' });
		el.createDiv({ cls: 'obk-color-section-title', text: title });
		return el.createDiv({ cls: 'obk-color-swatches' });
	};

	const makeSwatch = (parent: HTMLElement, spec: ColorSpec | null, title: string): HTMLElement => {
		const sw = parent.createDiv({ cls: CSS_CLASSES.COLUMN_COLOR_SWATCH });
		sw.setAttribute('title', title);
		sw.setAttribute('role', 'button');
		if (spec) sw.style.background = colorSpecToCss(spec);
		else sw.classList.add(CSS_CLASSES.COLUMN_COLOR_NONE);
		const isActive = spec
			? selected !== null && selected.base === spec.base && (!spec.strength || selected.strength === spec.strength)
			: selected === null;
		if (isActive) sw.classList.add(CSS_CLASSES.COLUMN_COLOR_SWATCH_ACTIVE);
		return sw;
	};

	// --- Theme colors -------------------------------------------------------
	const themeRow = section('Цвета темы');
	makeSwatch(themeRow, null, 'Без цвета').addEventListener('click', () => {
		selected = null;
		opts.onCommit(null);
		close();
	});
	for (const color of COLOR_PALETTE) {
		makeSwatch(themeRow, { base: color.name, strength: 0 }, color.name).addEventListener('click', () => {
			selected = { base: color.name, strength: strengthOf() };
			opts.onCommit(formatColorSpec(selected));
			close();
		});
	}

	// --- My colors ----------------------------------------------------------
	const mineWrap = popover.createDiv({ cls: 'obk-color-section' });
	mineWrap.createDiv({ cls: 'obk-color-section-title', text: 'Мои цвета' });
	const mineRow = mineWrap.createDiv({ cls: 'obk-color-swatches' });
	const renderMine = () => {
		mineRow.replaceChildren();
		const colors = opts.palette.get();
		if (colors.length === 0) {
			mineRow.createDiv({ cls: 'obk-color-empty', text: 'Настройте свой цвет ниже — он сохранится здесь' });
			return;
		}
		for (const specStr of colors) {
			const spec = parseColorSpec(specStr);
			if (!spec) continue;
			const sw = makeSwatch(mineRow, spec, `${specStr} — ПКМ: удалить из палитры`);
			sw.classList.add('obk-color-swatch--custom');
			sw.style.setProperty('--obk-swatch-alpha', `${Math.max(0.25, spec.strength / 100)}`);
			sw.addEventListener('click', () => {
				selected = spec;
				opts.onCommit(formatColorSpec(spec));
				close();
			});
			sw.addEventListener('contextmenu', (e) => {
				e.preventDefault();
				void opts.palette.set(opts.palette.get().filter((c) => c !== specStr)).then(renderMine);
			});
		}
	};

	// --- Custom color -------------------------------------------------------
	const custom = popover.createDiv({ cls: 'obk-color-section obk-color-custom' });
	custom.createDiv({ cls: 'obk-color-section-title', text: 'Свой цвет' });
	const pickRow = custom.createDiv({ cls: 'obk-color-row' });
	const colorInput = pickRow.createEl('input', { type: 'color', cls: 'obk-color-input' });
	const hexInput = pickRow.createEl('input', { type: 'text', cls: 'obk-color-hex' });
	hexInput.setAttribute('maxlength', '7');
	hexInput.setAttribute('spellcheck', 'false');

	const strengthRow = custom.createDiv({ cls: 'obk-color-row' });
	strengthRow.createSpan({ cls: 'obk-color-label', text: 'Насыщенность' });
	const strengthInput = strengthRow.createEl('input', { type: 'range', cls: 'obk-color-strength' });
	strengthInput.min = '0';
	strengthInput.max = '100';
	strengthInput.step = '1';
	const strengthValue = strengthRow.createSpan({ cls: 'obk-color-strength-value' });

	const saveBtn = custom.createEl('button', { cls: 'mod-cta obk-color-save', text: 'Применить и сохранить' });

	function syncCustomInputs(): void {
		const hex = cssColorToHex(doc, selected ? colorSpecToCss(selected) : '#888888');
		colorInput.value = hex;
		hexInput.value = hex;
		strengthInput.value = String(strengthOf());
		strengthValue.textContent = `${strengthOf()}%`;
	}

	const draft = (): ColorSpec => {
		const hex = HEX_RE.test(hexInput.value.trim()) ? hexInput.value.trim().toLowerCase() : colorInput.value.toLowerCase();
		// Keep a theme color if the picker still shows it unchanged.
		const base =
			selected && !selected.base.startsWith('#') && cssColorToHex(doc, colorSpecToCss(selected)) === hex
				? selected.base
				: hex;
		return { base, strength: Number(strengthInput.value) };
	};

	const preview = () => {
		strengthValue.textContent = `${strengthInput.value}%`;
		opts.onPreview(formatColorSpec(draft()));
	};
	colorInput.addEventListener('input', () => {
		hexInput.value = colorInput.value;
		preview();
	});
	hexInput.addEventListener('input', () => {
		const v = hexInput.value.trim();
		if (HEX_RE.test(v)) {
			colorInput.value = v.toLowerCase();
			preview();
		}
	});
	strengthInput.addEventListener('input', preview);
	// Strength alone (on any color) commits when the slider is released.
	strengthInput.addEventListener('change', () => {
		if (!selected) return;
		selected = { ...selected, strength: Number(strengthInput.value) };
		opts.onCommit(formatColorSpec(selected));
	});
	saveBtn.addEventListener('click', () => {
		selected = draft();
		const spec = formatColorSpec(selected);
		opts.onCommit(spec);
		void opts.palette.set(addToPalette(opts.palette.get(), spec));
		close();
	});
	for (const input of [hexInput]) {
		input.addEventListener('keydown', (e) => {
			e.stopPropagation();
			if (e.key === 'Enter') saveBtn.click();
			if (e.key === 'Escape') close();
		});
	}

	renderMine();
	syncCustomInputs();

	// --- Position & dismissal ------------------------------------------------
	doc.body.appendChild(popover);
	const rect = opts.anchorEl.getBoundingClientRect();
	const win = doc.defaultView;
	const width = popover.offsetWidth || 248;
	const height = popover.offsetHeight || 320;
	const maxLeft = (win?.innerWidth ?? 1200) - width - 8;
	const maxTop = (win?.innerHeight ?? 800) - height - 8;
	popover.style.left = `${Math.max(8, Math.min(rect.left, maxLeft))}px`;
	popover.style.top = `${Math.max(8, Math.min(rect.bottom + 4, maxTop))}px`;

	const dismiss = (e: MouseEvent) => {
		if (e.target instanceof Node && !popover.contains(e.target) && e.target !== opts.anchorEl) close();
	};
	const onKey = (e: KeyboardEvent) => {
		if (e.key === 'Escape') close();
	};
	let closed = false;
	function close(): void {
		if (closed) return;
		closed = true;
		// Drop any un-committed preview.
		opts.onPreview(selected ? formatColorSpec(selected) : null);
		popover.remove();
		doc.removeEventListener('mousedown', dismiss, true);
		doc.removeEventListener('keydown', onKey, true);
		opts.onClose();
	}
	// Defer so the click that opened the popover doesn't close it.
	window.setTimeout(() => {
		if (closed) return;
		doc.addEventListener('mousedown', dismiss, true);
		doc.addEventListener('keydown', onKey, true);
	}, 0);
	return { el: popover, close };
}
