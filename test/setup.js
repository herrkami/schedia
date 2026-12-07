import { expect } from 'vitest';
import { Temporal } from '../src/time/temporal_utils.js';

const TEMPORAL_TYPES = [
    Temporal.Instant,
    Temporal.Duration,
    Temporal.ZonedDateTime,
    Temporal.PlainDateTime,
    Temporal.PlainDate,
    Temporal.PlainTime,
];

const temporalType = (value) =>
    TEMPORAL_TYPES.find((type) => value instanceof type);

// Temporal objects have no own enumerable keys, so `toMatchObject` would
// match any two of them: compare by type and value instead.
expect.addEqualityTesters([
    function equalTemporal(a, b) {
        const type = temporalType(a) ?? temporalType(b);
        if (!type) return undefined;
        return (
            temporalType(a) === type &&
            temporalType(b) === type &&
            a.toString() === b.toString()
        );
    },
]);
