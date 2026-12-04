import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import {
    DEFAULT_OPTIONS,
    DEFAULT_VIEW_MODES,
} from '../../src/render/view_modes';

const berlin = 'Europe/Berlin';
const day = DEFAULT_VIEW_MODES.find((mode) => mode.name === 'Day');
// Sunday 23:00Z is Monday 00:00 in Berlin (CET)
const berlinMonday = Temporal.Instant.from('2026-03-01T23:00:00Z');

describe('view modes read the given time zone', () => {
    test('thick_line marks Monday in Berlin, not in UTC', () => {
        expect(day.thick_line(berlinMonday, berlin)).toBe(true);
        expect(day.thick_line(berlinMonday, 'UTC')).toBe(false);
    });

    test('is_weekend follows the zone', () => {
        const saturdayNight = Temporal.Instant.from('2026-03-06T23:00:00Z');
        expect(DEFAULT_OPTIONS.is_weekend(saturdayNight, berlin)).toBe(true);
        expect(DEFAULT_OPTIONS.is_weekend(saturdayNight, 'UTC')).toBe(false);
    });

    test('day labels use the zone date', () => {
        expect(day.minor_label(berlinMonday, null, 'en', berlin)).toBe('2');
        expect(day.major_label(berlinMonday, null, 'en', berlin)).toBe('March');
    });
});
