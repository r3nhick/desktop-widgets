import { test, expect } from 'bun:test';
import { mixHex, tintById, TINTS } from '../lib/tintPalette.js';

test('mixHex endpoints', () => {
    expect(mixHex('#000000', '#ffffff', 0).toLowerCase()).toBe('#000000');
    expect(mixHex('#000000', '#ffffff', 1).toLowerCase()).toBe('#ffffff');
});

test('tintById finds known tint', () => {
    expect(tintById(TINTS[0].id)).toBe(TINTS[0]);
});
