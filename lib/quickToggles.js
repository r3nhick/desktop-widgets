// Quick Toggles widget: pure data and rules (no gi imports; tested by bun).

export const TOGGLES = [
    {id: 'wifi', name: 'Wi‑Fi', panel: 'wifi'},
    {id: 'bluetooth', name: 'Bluetooth', panel: 'bluetooth'},
    {id: 'dnd', name: 'Do Not Disturb', panel: 'notifications'},
    {id: 'dark', name: 'Dark Style', panel: 'background'},
    {id: 'nightlight', name: 'Night Light', panel: 'display'},
    {id: 'keepawake', name: 'Keep Awake', panel: 'power'},
    {id: 'mic', name: 'Microphone', panel: 'sound'},
    {id: 'sound', name: 'Sound', panel: 'sound'},
    {id: 'power', name: 'Power Mode', panel: 'power'},
];

// Names too long for narrow tiles (row / stack modes) get a short form.
export const COMPACT_NAMES = {dnd: 'DND'};

export const TOGGLE_IDS = TOGGLES.map(t => t.id);
export const DEFAULT_ITEMS = ['wifi', 'bluetooth', 'dnd', 'dark', 'nightlight', 'sound'];

export function toggleInfo(id) {
    return TOGGLES.find(t => t.id === id) ?? null;
}

// Sizes the widget supports, how many tiles each shows, and whether tiles
// carry a name + status line (false = icons only).
export const SIZE_LAYOUT = {
    mini: {capacity: 4, columns: 4, text: false},
    small: {capacity: 4, columns: 2, text: false},   // stack: disc + name
    medium: {capacity: 4, columns: 2, text: true},
};
export const SUPPORTED_SIZES = Object.keys(SIZE_LAYOUT);

// Known ids only, no duplicates, user order kept. Not an array → defaults.
export function parseItems(value) {
    if (!Array.isArray(value))
        return [...DEFAULT_ITEMS];
    const seen = new Set();
    return value.map(String).filter(id => TOGGLE_IDS.includes(id) && !seen.has(id) && seen.add(id));
}

// The tiles a widget of this size shows: the first N in user order.
export function visibleItems(items, size) {
    const layout = SIZE_LAYOUT[size] ?? SIZE_LAYOUT.medium;
    return parseItems(items).slice(0, layout.capacity);
}

// Columns actually used: never more than there are tiles, so 1–2 tiles
// spread over the whole width instead of huddling on the left.
export function columnsFor(size, count) {
    const {columns} = SIZE_LAYOUT[size] ?? SIZE_LAYOUT.medium;
    return Math.max(1, Math.min(count, columns));
}

export function rowsFor(size, count) {
    return Math.max(1, Math.ceil(count / columnsFor(size, count)));
}

// Rows of ids for the grid.
export function gridRows(ids, size) {
    const columns = columnsFor(size, ids.length);
    const rows = [];
    for (let i = 0; i < ids.length; i += columns)
        rows.push(ids.slice(i, i + columns));
    return rows;
}

const PAD = 12;
const GAP = 10;

// How tiles look, from the real pane size and how many tiles there are, so
// they always fill the space instead of floating in it.
//   icon  — mini: only discs, spread over the row
//   stack — small: disc with its name underneath
//   card  — tall tile: disc on top, name + status below (medium with ≤2, big sizes)
//   row   — short tile: disc left, name + status right
export function tileLayout(size, count, width, height) {
    const columns = columnsFor(size, count);
    const rows = rowsFor(size, count);
    const tileW = (width - 2 * PAD - (columns - 1) * GAP) / columns;
    const tileH = (height - 2 * PAD - (rows - 1) * GAP) / rows;
    const text = SIZE_LAYOUT[size]?.text ?? true;
    let mode;
    if (count === 1)
        mode = 'icon'; // a lone toggle is just one big disc
    else if (!text)
        mode = size === 'mini' ? 'icon' : 'stack';
    else
        mode = tileH >= 110 ? 'card' : 'row';
    let disc;
    if (mode === 'icon')
        disc = Math.min(tileH - 8, tileW - 8, count === 1 ? 112 : 64);
    else if (mode === 'stack')
        disc = Math.min(tileH - 26, tileW - 8, 58);
    else if (mode === 'card')
        disc = Math.min(58, Math.max(44, Math.floor(tileH * 0.34)));
    else
        disc = Math.min(44, tileH - 16);
    disc = Math.max(32, Math.floor(disc));
    return {mode, columns, rows, tileW: Math.floor(tileW), tileH: Math.floor(tileH), disc,
        icon: Math.round(disc * (mode === 'row' ? 0.46 : 0.42))};
}

// "Small shows the first 4 of 6" style hints for prefs: sizes that cut.
export function capacityHints(count) {
    return SUPPORTED_SIZES
        .filter(size => SIZE_LAYOUT[size].capacity < count)
        .map(size => ({size, shown: SIZE_LAYOUT[size].capacity, of: count}));
}

export const POWER_PROFILES = ['power-saver', 'balanced', 'performance'];

// Next profile on click: power saver → balanced → performance → power saver,
// skipping profiles the machine does not offer.
export function nextPowerProfile(current, available = POWER_PROFILES) {
    const offered = POWER_PROFILES.filter(p => available.includes(p));
    if (offered.length === 0)
        return null;
    const i = offered.indexOf(current);
    return offered[(i + 1) % offered.length];
}

// Move an id inside the list (drag to reorder in prefs).
export function moveItem(items, from, to) {
    const list = [...items];
    if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to)
        return list;
    const [id] = list.splice(from, 1);
    list.splice(to, 0, id);
    return list;
}
