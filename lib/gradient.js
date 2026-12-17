// Background gradients: spec parsing and shader uniforms. Pure (no gi
// imports) so both the shell and prefs can use it, and bun can test it.
//
// Spec: {dir, colors}. dir is where the gradient runs TO (like CSS
// "to bottom right"): 't','tr','r','br','b','bl','l','tl', or 'radial'
// (first colour in the centre). colors: 2..MAX_STOPS '#rrggbb' strings,
// spread evenly.

export const MAX_STOPS = 6;
export const MIN_STOPS = 2;

// [dx, dy] in screen space (y grows down).
export const DIRECTIONS = {
    tl: [-1, -1], t: [0, -1], tr: [1, -1],
    l: [-1, 0], radial: [0, 0], r: [1, 0],
    bl: [-1, 1], b: [0, 1], br: [1, 1],
};

// Row-major 3×3 order for direction pickers, with the arrow drawn on each.
export const DIRECTION_GRID = [
    ['tl', '↖'], ['t', '↑'], ['tr', '↗'],
    ['l', '←'], ['radial', '◎'], ['r', '→'],
    ['bl', '↙'], ['b', '↓'], ['br', '↘'],
];

// Curated palettes: neighbouring hues or one hue in several depths, so text
// on top stays readable. Ordered dark → light → vivid for the pickers.
// `name` is an English label; callers translate it with _().
export const PRESETS = [
    {id: 'graphite', name: 'Graphite', colors: ['#232526', '#414345']},
    {id: 'midnight', name: 'Midnight', colors: ['#0f2027', '#203a43', '#2c5364']},
    {id: 'twilight', name: 'Twilight', colors: ['#0f0c29', '#302b63', '#24243e']},
    {id: 'abyss', name: 'Abyss', colors: ['#141e30', '#243b55']},
    {id: 'forest', name: 'Forest', colors: ['#134e5e', '#71b280']},
    {id: 'dusk', name: 'Dusk', colors: ['#2b5876', '#4e4376']},
    {id: 'aubergine', name: 'Aubergine', colors: ['#42275a', '#734b6d']},
    {id: 'ember', name: 'Ember', colors: ['#3a1c71', '#d76d77', '#ffaf7b']},
    {id: 'sunset', name: 'Sunset', colors: ['#ee0979', '#ff6a00']},
    {id: 'peach', name: 'Peach', colors: ['#ffd3a5', '#fd6585']},
    {id: 'blossom', name: 'Blossom', colors: ['#fbc2eb', '#a6c1ee']},
    {id: 'sky', name: 'Sky', colors: ['#a1c4fd', '#c2e9fb']},
    {id: 'mint', name: 'Mint', colors: ['#d4fc79', '#96e6a1']},
    {id: 'lagoon', name: 'Lagoon', colors: ['#43cea2', '#185a9d']},
    {id: 'aurora', name: 'Aurora', colors: ['#00c9a7', '#3d84a8', '#845ec2']},
    {id: 'neon', name: 'Neon', colors: ['#f72585', '#7209b7', '#3a0ca3', '#4cc9f0']},
];

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function normalizeHex(value) {
    const s = String(value ?? '').trim();
    if (!HEX_RE.test(s))
        return null;
    const h = s.slice(1).toLowerCase();
    return h.length === 3 ? `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}` : `#${h}`;
}

export function hexToRgb(hex) {
    const h = normalizeHex(hex);
    if (!h)
        return null;
    return {
        r: parseInt(h.slice(1, 3), 16) / 255,
        g: parseInt(h.slice(3, 5), 16) / 255,
        b: parseInt(h.slice(5, 7), 16) / 255,
    };
}

// Accepts a spec object or its JSON string. Returns a clean spec or null
// (null = no gradient). Invalid colours are dropped; extra ones cut off.
export function parseGradient(value) {
    let spec = value;
    if (typeof spec === 'string') {
        if (!spec.trim())
            return null;
        try {
            spec = JSON.parse(spec);
        } catch (_e) {
            return null;
        }
    }
    if (!spec || typeof spec !== 'object' || !Array.isArray(spec.colors))
        return null;

    const colors = spec.colors.map(normalizeHex).filter(Boolean).slice(0, MAX_STOPS);
    if (colors.length < MIN_STOPS)
        return null;

    const dir = Object.hasOwn(DIRECTIONS, spec.dir) ? spec.dir : 'b';
    return {dir, colors};
}

export function serializeGradient(spec) {
    const clean = parseGradient(spec);
    return clean ? JSON.stringify(clean) : '';
}

// Per-widget override wins: 'none' turns the gradient off for that widget,
// a valid spec replaces the global one, anything else inherits global.
export function effectiveGradient(widgetBackground, globalValue) {
    if (widgetBackground === 'none')
        return null;
    return parseGradient(widgetBackground) ?? parseGradient(globalValue);
}

// Uniforms for the glass shader: grad = [dx, dy, radial, count],
// stops = MAX_STOPS rgba arrays (unused ones repeat the last colour).
export function gradientUniforms(spec) {
    const clean = parseGradient(spec);
    if (!clean)
        return {grad: [0, 0, 0, 0], stops: Array.from({length: MAX_STOPS}, () => [0, 0, 0, 0])};

    const [dx, dy] = DIRECTIONS[clean.dir];
    const rgb = clean.colors.map(hexToRgb);
    const stops = Array.from({length: MAX_STOPS}, (_, i) => {
        const c = rgb[Math.min(i, rgb.length - 1)];
        return [c.r, c.g, c.b, 1];
    });
    return {
        grad: [dx, dy, clean.dir === 'radial' ? 1 : 0, rgb.length],
        stops,
    };
}

// Same position math as the shader: q is the point in [-1, 1]² (y down).
export function gradientPosition(dir, qx, qy) {
    const [dx, dy] = DIRECTIONS[dir] ?? DIRECTIONS.b;
    if (dir === 'radial')
        return Math.min(1, Math.hypot(qx, qy) / Math.SQRT2);
    const t = ((qx * dx + qy * dy) / (Math.abs(dx) + Math.abs(dy)) + 1) / 2;
    return Math.min(1, Math.max(0, t));
}

// Cairo LinearGradient endpoints [x0, y0, x1, y1] for a w×h box that match
// gradientPosition: t = 0 and 1 at opposite corners/edges, with isolines
// running corner to corner (normalized space), not perpendicular in pixels.
export function linearEndpoints(dir, w, h) {
    const [dx, dy] = DIRECTIONS[dir] ?? DIRECTIONS.b;
    const n = dx * dx / (w * w) + dy * dy / (h * h);
    const c = n > 0 ? (Math.abs(dx) + Math.abs(dy)) / (2 * n) : 0;
    const vx = dx / w * c, vy = dy / h * c;
    return [w / 2 - vx, h / 2 - vy, w / 2 + vx, h / 2 + vy];
}

// Colour at t ∈ [0, 1] (used for previews and as a solid fallback).
export function colorAt(spec, t) {
    const clean = parseGradient(spec);
    if (!clean)
        return null;
    const rgb = clean.colors.map(hexToRgb);
    const seg = Math.min(1, Math.max(0, t)) * (rgb.length - 1);
    const i = Math.min(Math.floor(seg), rgb.length - 2);
    const f = seg - i;
    const a = rgb[i], b = rgb[i + 1];
    return {r: a.r + (b.r - a.r) * f, g: a.g + (b.g - a.g) * f, b: a.b + (b.b - a.b) * f};
}

// Mean colour of a list of hex colours (the colour a newly added stop gets).
export function averageHex(colors) {
    const rgb = colors.map(hexToRgb).filter(Boolean);
    if (rgb.length === 0)
        return '#808080';
    const mean = key => rgb.reduce((sum, c) => sum + c[key], 0) / rgb.length;
    const hex = v => Math.round(v * 255).toString(16).padStart(2, '0');
    return `#${hex(mean('r'))}${hex(mean('g'))}${hex(mean('b'))}`;
}

// Insert `color` after index `at` (clamped). Returns the new list.
export function insertColor(colors, at, color) {
    const i = Math.min(Math.max(at, -1), colors.length - 1) + 1;
    return [...colors.slice(0, i), color, ...colors.slice(i)];
}
