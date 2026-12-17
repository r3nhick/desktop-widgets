import { test, expect, describe } from 'bun:test';
import {
    DEFAULT_ITEMS, TOGGLE_IDS, capacityHints, gridRows, moveItem, nextPowerProfile,
    parseItems, toggleInfo, visibleItems,
} from '../lib/quickToggles.js';

test('9 toggles, each with name and settings panel', () => {
    expect(TOGGLE_IDS.length).toBe(9);
    for (const id of TOGGLE_IDS) {
        expect(toggleInfo(id).name).toBeTruthy();
        expect(toggleInfo(id).panel).toBeTruthy();
    }
    expect(toggleInfo('nope')).toBeNull();
});

describe('parseItems', () => {
    test('non-array → defaults', () => expect(parseItems(undefined)).toEqual(DEFAULT_ITEMS));
    test('drops unknown and duplicates, keeps order', () => {
        expect(parseItems(['mic', 'x', 'wifi', 'mic'])).toEqual(['mic', 'wifi']);
    });
    test('empty stays empty (no toggles selected)', () => expect(parseItems([])).toEqual([]));
});

describe('visibleItems (capacity per size)', () => {
    const all = [...TOGGLE_IDS];
    test.each([['mini', 4], ['small', 4], ['medium', 4]])('%s shows %i', (size, n) => {
        expect(visibleItems(all, size).length).toBe(n);
    });
    test('first N in user order', () => {
        expect(visibleItems(['power', 'mic', 'wifi', 'dnd', 'dark'], 'small')).toEqual(['power', 'mic', 'wifi', 'dnd']);
    });
    test('unknown size behaves like medium', () => expect(visibleItems(all, 'huge').length).toBe(4));
});

test('gridRows splits by columns', () => {
    expect(gridRows(['a', 'b', 'c', 'd', 'e'], 'medium')).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
    expect(gridRows(['a', 'b', 'c', 'd'], 'mini')).toEqual([['a', 'b', 'c', 'd']]);
    expect(gridRows([], 'medium')).toEqual([]);
});

test('capacityHints lists only the sizes that cut', () => {
    expect(capacityHints(4)).toEqual([]);
    expect(capacityHints(6).map(h => h.size)).toEqual(['mini', 'small', 'medium']);
    expect(capacityHints(6).map(h => h.size)).toEqual(['mini', 'small', 'medium']);
});

describe('nextPowerProfile', () => {
    test('cycles', () => {
        expect(nextPowerProfile('power-saver')).toBe('balanced');
        expect(nextPowerProfile('balanced')).toBe('performance');
        expect(nextPowerProfile('performance')).toBe('power-saver');
    });
    test('skips profiles the machine lacks', () => {
        expect(nextPowerProfile('balanced', ['power-saver', 'balanced'])).toBe('power-saver');
    });
    test('unknown current → first offered; none offered → null', () => {
        expect(nextPowerProfile('???')).toBe('power-saver');
        expect(nextPowerProfile('balanced', [])).toBeNull();
    });
});

test('moveItem', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
});

import {columnsFor, tileLayout} from '../lib/quickToggles.js';

describe('tileLayout (tiles fill the pane)', () => {
    test('mini spreads 1–4 icons over one row', () => {
        expect(columnsFor('mini', 2)).toBe(2);
        const t = tileLayout('mini', 2, 255, 120);
        expect(t.mode).toBe('icon');
        expect(t.rows).toBe(1);
        expect(t.disc).toBeGreaterThanOrEqual(56);
    });
    test('small is disc + name', () => expect(tileLayout('small', 4, 190, 190).mode).toBe('stack'));
    test('medium: 2 tiles are big cards, 4 are rows', () => {
        expect(tileLayout('medium', 2, 395, 190).mode).toBe('card');
        expect(tileLayout('medium', 4, 395, 190).mode).toBe('row');
    });
    test('a single toggle is one big disc', () => {
        for (const size of ['mini', 'small', 'medium']) {
            const t = tileLayout(size, 1, {mini: 255, small: 190, medium: 395}[size], size === 'mini' ? 120 : 190);
            expect(t.mode).toBe('icon');
        }
        expect(tileLayout('small', 1, 190, 190).disc).toBeGreaterThanOrEqual(100);
    });
    test('disc never below 32', () => expect(tileLayout('medium', 4, 100, 60).disc).toBe(32));
});
