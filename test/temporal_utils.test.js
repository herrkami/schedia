import { describe, expect, test } from 'vitest';
import { parseDuration, parseInstant } from '../src/temporal_utils.js';

describe('parseDuration', () => {
    test.each([
        ['3h', 'PT3H'],
        ['2w', 'P2W'],
        ['30min', 'PT30M'],
        ['1m', 'P1M'],
        ['PT3H', 'PT3H'],
        ['P1DT2H', 'P1DT2H'],
        ['1d 2h', 'P1DT2H'],
    ])('%s', (input, expected) => {
        expect(parseDuration(input).toString()).toBe(expected);
    });
});

describe('parseInstant', () => {
    test.each([
        ['date', '2026-03-02', '2026-03-02T00:00:00Z'],
        ['plain', '2026-03-02 10:00', '2026-03-02T10:00:00Z'],
        ['dotted time', '2026-03-02 10.30.15', '2026-03-02T10:30:15Z'],
        ['UTC', '2026-03-02T10:00:00Z', '2026-03-02T10:00:00Z'],
        ['offset', '2026-03-02T10:00:00+09:00', '2026-03-02T01:00:00Z'],
        ['compact offset', '2026-03-02T10:00+0900', '2026-03-02T01:00:00Z'],
        ['zone', '2026-03-02T10:00:00[Asia/Tokyo]', '2026-03-02T01:00:00Z'],
        [
            'offset and zone',
            '2026-03-02T10:00:00+09:00[Asia/Tokyo]',
            '2026-03-02T01:00:00Z',
        ],
    ])('%s', (_, input, expected) => {
        expect(parseInstant(input).toString()).toBe(expected);
    });
});
