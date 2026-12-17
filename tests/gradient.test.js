import { test, expect, describe } from 'bun:test';
import {
    MAX_STOPS, colorAt, effectiveGradient, gradientPosition, gradientUniforms, linearEndpoints,
    normalizeHex, parseGradient, serializeGradient,
} from '../lib/gradient.js';

const spec = {dir: 'br', colors: ['#000000', '#ffffff']};

describe('normalizeHex', () => {
    test('expands short and lowercases', () => {
        expect(normalizeHex('#ABC')).toBe('#aabbcc');
        expect(normalizeHex(' #FF0000 ')).toBe('#ff0000');
    });
    test('rejects junk', () => {
        for (const v of ['red', '#12', '#gggggg', '', null, undefined, 'rgba(0,0,0,1)'])
            expect(normalizeHex(v)).toBeNull();
    });
});

describe('parseGradient', () => {
    test('object and JSON string', () => {
        expect(parseGradient(spec)).toEqual(spec);
        expect(parseGradient(JSON.stringify(spec))).toEqual(spec);
    });
    test('empty / broken / too few colours → null', () => {
        expect(parseGradient('')).toBeNull();
        expect(parseGradient('{oops')).toBeNull();
        expect(parseGradient({dir: 'b', colors: ['#fff']})).toBeNull();
        expect(parseGradient({dir: 'b', colors: ['#fff', 'nope']})).toBeNull();
        expect(parseGradient('none')).toBeNull();
    });
    test('caps at MAX_STOPS and drops invalid', () => {
        const colors = ['#111', 'bad', '#222', '#333', '#444', '#555', '#666', '#777'];
        const out = parseGradient({dir: 'r', colors});
        expect(out.colors.length).toBe(MAX_STOPS);
        expect(out.colors[1]).toBe('#222222');
    });
    test('unknown direction → b', () => {
        expect(parseGradient({dir: 'up', colors: ['#000', '#fff']}).dir).toBe('b');
    });
});

test('serializeGradient round-trips and empties invalid', () => {
    expect(parseGradient(serializeGradient(spec))).toEqual(spec);
    expect(serializeGradient(null)).toBe('');
});

describe('effectiveGradient', () => {
    const global = JSON.stringify({dir: 't', colors: ['#111111', '#222222']});
    test('none turns it off', () => expect(effectiveGradient('none', global)).toBeNull());
    test('widget override wins', () => expect(effectiveGradient(spec, global)).toEqual(spec));
    test('falls back to global', () => {
        expect(effectiveGradient(undefined, global).dir).toBe('t');
        expect(effectiveGradient({junk: 1}, global).dir).toBe('t');
    });
    test('nothing set', () => expect(effectiveGradient(undefined, '')).toBeNull());
});

describe('gradientUniforms', () => {
    test('linear', () => {
        const u = gradientUniforms(spec);
        expect(u.grad).toEqual([1, 1, 0, 2]);
        expect(u.stops.length).toBe(MAX_STOPS);
        expect(u.stops[5]).toEqual([1, 1, 1, 1]); // padded with last colour
    });
    test('radial', () => {
        expect(gradientUniforms({dir: 'radial', colors: ['#000', '#fff', '#f00']}).grad).toEqual([0, 0, 1, 3]);
    });
    test('null spec → count 0', () => {
        expect(gradientUniforms(null).grad[3]).toBe(0);
    });
});

describe('gradientPosition', () => {
    test('br runs top-left → bottom-right', () => {
        expect(gradientPosition('br', -1, -1)).toBe(0);
        expect(gradientPosition('br', 1, 1)).toBe(1);
        expect(gradientPosition('br', 0, 0)).toBe(0.5);
    });
    test('t runs bottom → top', () => {
        expect(gradientPosition('t', 0, 1)).toBe(0);
        expect(gradientPosition('t', 0, -1)).toBe(1);
    });
    test('radial centre → corner', () => {
        expect(gradientPosition('radial', 0, 0)).toBe(0);
        expect(gradientPosition('radial', 1, 1)).toBeCloseTo(1);
    });
});

describe('linearEndpoints matches gradientPosition', () => {
    // t at pixel (x, y) along the Cairo line must equal the shader's t.
    const cairoT = ([x0, y0, x1, y1], x, y) => {
        const vx = x1 - x0, vy = y1 - y0;
        return Math.min(1, Math.max(0, ((x - x0) * vx + (y - y0) * vy) / (vx * vx + vy * vy)));
    };
    for (const dir of ['t', 'tr', 'r', 'br', 'b', 'bl', 'l', 'tl']) {
        test(dir, () => {
            const w = 300, h = 80, e = linearEndpoints(dir, w, h);
            for (const [x, y] of [[0, 0], [w, h], [w, 0], [0, h], [w / 2, h / 2], [75, 60]])
                expect(cairoT(e, x, y)).toBeCloseTo(gradientPosition(dir, x / w * 2 - 1, y / h * 2 - 1));
        });
    }
});

describe('colorAt', () => {
    const three = {dir: 'r', colors: ['#000000', '#ffffff', '#000000']};
    test('ends and middle', () => {
        expect(colorAt(spec, 0)).toEqual({r: 0, g: 0, b: 0});
        expect(colorAt(spec, 1)).toEqual({r: 1, g: 1, b: 1});
        expect(colorAt(three, 0.5).r).toBeCloseTo(1);
        expect(colorAt(three, 0.25).r).toBeCloseTo(0.5);
    });
    test('clamps t', () => {
        expect(colorAt(spec, -3)).toEqual({r: 0, g: 0, b: 0});
        expect(colorAt(spec, 9)).toEqual({r: 1, g: 1, b: 1});
    });
});

import {averageHex, insertColor} from '../lib/gradient.js';

describe('add-colour helpers', () => {
    test('averageHex is the mean of all colours', () => {
        expect(averageHex(['#000000', '#ffffff'])).toBe('#808080');
        expect(averageHex(['#ff0000', '#00ff00', '#0000ff'])).toBe('#555555');
    });
    test('averageHex of nothing is grey', () => expect(averageHex([])).toBe('#808080'));
    test('insertColor puts the colour after the index', () => {
        expect(insertColor(['a', 'b', 'c'], 0, 'x')).toEqual(['a', 'x', 'b', 'c']);
        expect(insertColor(['a', 'b', 'c'], 2, 'x')).toEqual(['a', 'b', 'c', 'x']);
        expect(insertColor(['a', 'b'], 9, 'x')).toEqual(['a', 'b', 'x']);
    });
});
