import { describe, expect, test } from 'vitest';
import { Temporal } from '../../src/time/temporal_utils.js';
import { TimeSet } from '../../src/time/time_set.js';

const at = (iso) => Temporal.Instant.from(iso);
const iv = (a, b) => ({ start: at(a), end: at(b) });
const A = TimeSet.of([[at('2026-01-01T00:00Z'), at('2026-01-03T00:00Z')]]);
const B = TimeSet.of([iv('2026-01-02T00:00Z', '2026-01-04T00:00Z')]);
const R = [at('2025-12-01T00:00Z'), at('2026-02-01T00:00Z')];

describe('TimeSet', () => {
    test('union merges overlapping', () =>
        expect(A.union(B).intervals(...R)).toEqual([
            iv('2026-01-01T00:00Z', '2026-01-04T00:00Z'),
        ]));
    test('intersection', () =>
        expect(A.intersection(B).intervals(...R)).toEqual([
            iv('2026-01-02T00:00Z', '2026-01-03T00:00Z'),
        ]));
    test('difference', () =>
        expect(A.difference(B).intervals(...R)).toEqual([
            iv('2026-01-01T00:00Z', '2026-01-02T00:00Z'),
        ]));
    test('difference with a subtrahend spanning two minuend Intervals', () =>
        expect(
            TimeSet.of([
                iv('2026-01-01T00:00Z', '2026-01-03T00:00Z'),
                iv('2026-01-04T00:00Z', '2026-01-06T00:00Z'),
            ])
                .difference(
                    TimeSet.of([iv('2026-01-02T00:00Z', '2026-01-05T00:00Z')]),
                )
                .intervals(...R),
        ).toEqual([
            iv('2026-01-01T00:00Z', '2026-01-02T00:00Z'),
            iv('2026-01-05T00:00Z', '2026-01-06T00:00Z'),
        ]));
    test('difference with several subtrahends inside one minuend', () =>
        expect(
            TimeSet.of([iv('2026-01-01T00:00Z', '2026-01-10T00:00Z')])
                .difference(
                    TimeSet.of([
                        iv('2026-01-02T00:00Z', '2026-01-03T00:00Z'),
                        iv('2026-01-05T00:00Z', '2026-01-06T00:00Z'),
                    ]),
                )
                .intervals(...R),
        ).toEqual([
            iv('2026-01-01T00:00Z', '2026-01-02T00:00Z'),
            iv('2026-01-03T00:00Z', '2026-01-05T00:00Z'),
            iv('2026-01-06T00:00Z', '2026-01-10T00:00Z'),
        ]));
    test('three-way intersection', () =>
        expect(
            TimeSet.of([iv('2026-01-01T00:00Z', '2026-01-10T00:00Z')])
                .intersection(
                    TimeSet.of([iv('2026-01-03T00:00Z', '2026-01-12T00:00Z')]),
                    TimeSet.of([iv('2026-01-02T00:00Z', '2026-01-06T00:00Z')]),
                )
                .intervals(...R),
        ).toEqual([iv('2026-01-03T00:00Z', '2026-01-06T00:00Z')]));
    test('touching Intervals merge', () =>
        expect(
            TimeSet.of([
                iv('2026-01-01T00:00Z', '2026-01-02T00:00Z'),
                iv('2026-01-02T00:00Z', '2026-01-03T00:00Z'),
            ]).intervals(...R),
        ).toEqual([iv('2026-01-01T00:00Z', '2026-01-03T00:00Z')]));
    test('clipped to the range', () =>
        expect(
            A.intervals(at('2026-01-02T00:00Z'), at('2026-01-05T00:00Z')),
        ).toEqual([iv('2026-01-02T00:00Z', '2026-01-03T00:00Z')]));
    test('always and never identities', () => {
        expect(TimeSet.always.intervals(...R)).toEqual([
            { start: R[0], end: R[1] },
        ]);
        expect(TimeSet.never.intervals(...R)).toEqual([]);
        expect(A.union(TimeSet.never).intervals(...R)).toEqual(
            A.intervals(...R),
        );
        expect(A.intersection(TimeSet.always).intervals(...R)).toEqual(
            A.intervals(...R),
        );
        expect(
            TimeSet.always
                .difference(A)
                .difference(TimeSet.always.difference(A))
                .intervals(...R),
        ).toEqual([]);
    });
    test('contains is half-open', () => {
        expect(A.contains(at('2026-01-01T00:00Z'))).toBe(true);
        expect(A.contains(at('2026-01-03T00:00Z'))).toBe(false);
    });
    test('structure is readable', () => {
        const u = A.union(B);
        expect(u.op).toBe('union');
        expect(u.args).toHaveLength(2);
        expect(u.args[0]).toBe(A);
        expect(u.args[1]).toBe(B);
    });
    test('equal sets give equal lists', () =>
        expect(A.union(B).intervals(...R)).toEqual(B.union(A).intervals(...R)));
    test('of rejects empty and reversed Intervals', () => {
        expect(() =>
            TimeSet.of([iv('2026-01-01T00:00Z', '2026-01-01T00:00Z')]),
        ).toThrow(RangeError);
        expect(() =>
            TimeSet.of([iv('2026-01-02T00:00Z', '2026-01-01T00:00Z')]),
        ).toThrow(RangeError);
    });
    test('variadic operands and difference with a gap', () => {
        const C = TimeSet.of([iv('2026-01-10T00:00Z', '2026-01-11T00:00Z')]);
        expect(A.union(B, C).intervals(...R)).toEqual([
            iv('2026-01-01T00:00Z', '2026-01-04T00:00Z'),
            iv('2026-01-10T00:00Z', '2026-01-11T00:00Z'),
        ]);
        const hole = TimeSet.of([iv('2026-01-05T00:00Z', '2026-01-06T00:00Z')]);
        expect(
            TimeSet.of([iv('2026-01-01T00:00Z', '2026-01-10T00:00Z')])
                .difference(hole)
                .intervals(...R),
        ).toEqual([
            iv('2026-01-01T00:00Z', '2026-01-05T00:00Z'),
            iv('2026-01-06T00:00Z', '2026-01-10T00:00Z'),
        ]);
    });
    test('empty or reversed range gives no Intervals', () =>
        expect(A.intervals(R[1], R[0])).toEqual([]));
});

describe('TimeSet.weekly', () => {
    const office = TimeSet.weekly(
        {
            mon: [
                ['09:00', '12:30'],
                ['13:30', '17:30'],
            ],
            fri: [['09:00', '24:00']],
        },
        'Europe/Berlin',
    );

    test('weekly in its own zone', () =>
        // Mon 2026-12-07; Berlin is UTC+1 in winter
        expect(
            office.intervals(at('2026-12-07T00:00Z'), at('2026-12-08T00:00Z')),
        ).toEqual([
            iv('2026-12-07T08:00Z', '2026-12-07T11:30Z'),
            iv('2026-12-07T12:30Z', '2026-12-07T16:30Z'),
        ]));
    test("'24:00' ends at next midnight", () =>
        expect(
            office.intervals(at('2026-12-11T00:00Z'), at('2026-12-13T00:00Z')),
        ).toEqual([iv('2026-12-11T08:00Z', '2026-12-11T23:00Z')]));
    test('across DST: wall clock kept', () =>
        // Mon 2026-03-30, after the spring change Berlin is UTC+2
        expect(
            office.intervals(
                at('2026-03-30T00:00Z'),
                at('2026-03-31T00:00Z'),
            )[0],
        ).toEqual(iv('2026-03-30T07:00Z', '2026-03-30T10:30Z')));
    test('no horizon', () => {
        // both are a Monday 10:00 Berlin
        expect(office.contains(at('2126-12-09T09:00Z'))).toBe(true);
        expect(office.contains(at('1926-12-06T09:00Z'))).toBe(true);
    });
    test('Interval clipped to the range', () =>
        expect(
            office.intervals(at('2026-12-07T10:00Z'), at('2026-12-07T12:00Z')),
        ).toEqual([iv('2026-12-07T10:00Z', '2026-12-07T11:30Z')]));
    test('invalid weekly input throws', () => {
        expect(() => TimeSet.weekly({ xyz: [] }, 'UTC')).toThrow(RangeError);
        expect(() =>
            TimeSet.weekly({ mon: [['10:00', '09:00']] }, 'UTC'),
        ).toThrow(RangeError);
        expect(() =>
            TimeSet.weekly({ mon: [['24:00', '24:00']] }, 'UTC'),
        ).toThrow(RangeError);
        expect(() =>
            TimeSet.weekly({ mon: [['9:00', '10:00']] }, 'UTC'),
        ).toThrow(RangeError);
        expect(() =>
            TimeSet.weekly({ mon: [['24:00', '25:00']] }, 'UTC'),
        ).toThrow(RangeError);
    });
    test('keeps days as given', () => {
        const days = { mon: [['09:00', '10:00']] };
        const set = TimeSet.weekly(days, 'UTC');
        expect(set.op).toBe('weekly');
        expect(set.args[0].days).toEqual(days);
        expect(set.args[0].timeZone).toBe('UTC');
    });
    test('mutating the input afterwards changes nothing', () => {
        const days = { mon: [['09:00', '10:00']] };
        const set = TimeSet.weekly(days, 'UTC');
        days.mon[0][1] = '99:99';
        days.xyz = [];
        expect(set.args[0].days).toEqual({ mon: [['09:00', '10:00']] });
        expect(Object.isFrozen(set.args[0].days.mon[0])).toBe(true);
        expect(
            set.intervals(at('2026-12-07T00:00Z'), at('2026-12-08T00:00Z')),
        ).toEqual([iv('2026-12-07T09:00Z', '2026-12-07T10:00Z')]);
    });
    test.each([
        [null],
        [undefined],
        ['mon'],
        [[]],
        [{ mon: '09:00' }],
        [{ mon: [null] }],
        [{ mon: ['09:00'] }],
        [{ mon: [['09:00']] }],
        [{ mon: [['09:00', 10]] }],
        [{ mon: [['09:00', '10:00', '11:00']] }],
        [{ mon: [['24:00', '25:00']] }],
    ])('malformed days %j throws RangeError', (days) =>
        expect(() => TimeSet.weekly(days, 'UTC')).toThrow(RangeError),
    );
    test('invalid time zone throws', () =>
        expect(() => TimeSet.weekly({}, 'Mars/Base')).toThrow(RangeError));
    describe('DST in Europe/Berlin', () => {
        const berlin = (range, day = 'sun') =>
            TimeSet.weekly({ [day]: [range] }, 'Europe/Berlin');
        const spring = [at('2026-03-29T00:00Z'), at('2026-03-30T00:00Z')];
        const autumn = [at('2026-10-24T22:00Z'), at('2026-10-26T00:00Z')];

        test('range inside the spring gap has no Interval', () =>
            expect(berlin(['02:30', '03:30']).intervals(...spring)).toEqual(
                [],
            ));
        test('range starting in the spring gap starts at the shifted time', () =>
            // 02:30 does not exist; 'compatible' reads it as 03:30 (+02:00)
            expect(berlin(['02:30', '04:00']).intervals(...spring)).toEqual([
                iv('2026-03-29T01:30Z', '2026-03-29T02:00Z'),
            ]));
        test('range across the autumn fold starts at the earlier occurrence', () =>
            expect(berlin(['02:00', '04:00']).intervals(...autumn)).toEqual([
                iv('2026-10-25T00:00Z', '2026-10-25T03:00Z'),
            ]));
        test("'24:00' on a DST day spans 23 h or 25 h", () => {
            const day = ['00:00', '24:00'];
            expect(
                berlin(day).intervals(
                    at('2026-03-28T00:00Z'),
                    at('2026-03-30T00:00Z'),
                ),
            ).toEqual([iv('2026-03-28T23:00Z', '2026-03-29T22:00Z')]);
            expect(
                berlin(day).intervals(
                    at('2026-10-24T00:00Z'),
                    at('2026-10-26T00:00Z'),
                ),
            ).toEqual([iv('2026-10-24T22:00Z', '2026-10-25T23:00Z')]);
        });
    });
    test('local date differs from the UTC date of the range', () =>
        // Sunday 23:30Z is Monday 00:30 in Berlin
        expect(
            TimeSet.weekly(
                { mon: [['00:00', '01:00']] },
                'Europe/Berlin',
            ).intervals(at('2026-12-06T23:30Z'), at('2026-12-07T00:00Z')),
        ).toEqual([iv('2026-12-06T23:30Z', '2026-12-07T00:00Z')]));
    test('weekly combines with Interval lists', () => {
        const christmas = TimeSet.of([
            iv('2026-12-24T23:00Z', '2026-12-27T23:00Z'),
        ]);
        expect(
            office.difference(christmas).contains(at('2026-12-25T09:00Z')),
        ).toBe(false);
    });

    describe('measure and take', () => {
        const far = at('2036-12-07T00:00Z');
        const hours = (n) => Temporal.Duration.from({ hours: n });

        test('measure counts only the set', () =>
            expect(
                office
                    .measure(at('2026-12-07T00:00Z'), at('2026-12-08T00:00Z'))
                    .toString(),
            ).toBe('PT7H30M'));
        test('measure balances to days', () =>
            expect(
                TimeSet.always
                    .measure(at('2026-01-01T00:00Z'), at('2026-01-03T06:00Z'))
                    .toString(),
            ).toBe('P2DT6H'));
        test('take splits at gaps', () =>
            expect(office.take(at('2026-12-07T10:00Z'), hours(4), far)).toEqual(
                [
                    iv('2026-12-07T10:00Z', '2026-12-07T11:30Z'),
                    iv('2026-12-07T12:30Z', '2026-12-07T15:00Z'),
                ],
            ));
        test('take starting inside an Interval keeps the start', () =>
            expect(office.take(at('2026-12-07T09:00Z'), hours(1), far)).toEqual(
                [iv('2026-12-07T09:00Z', '2026-12-07T10:00Z')],
            ));
        test('weekly take across a DST change keeps the wall clock', () =>
            // Fri 2026-03-27 is UTC+1, Mon 2026-03-30 is UTC+2
            expect(office.take(at('2026-03-27T18:00Z'), hours(8), far)).toEqual(
                [
                    iv('2026-03-27T18:00Z', '2026-03-27T23:00Z'),
                    iv('2026-03-30T07:00Z', '2026-03-30T10:00Z'),
                ],
            ));
        test('take starts at the next available instant', () =>
            expect(office.take(at('2026-12-05T10:00Z'), hours(1), far)).toEqual(
                [iv('2026-12-07T08:00Z', '2026-12-07T09:00Z')],
            ));
        test('take returns null when it does not fit', () => {
            expect(
                TimeSet.never.take(at('2026-01-01T00:00Z'), hours(1), far),
            ).toBeNull();
            expect(
                office.take(
                    at('2026-12-07T00:00Z'),
                    Temporal.Duration.from('P1D'),
                    at('2026-12-08T00:00Z'),
                ),
            ).toBeNull();
        });
        test('take with always is exact time across DST', () =>
            expect(
                TimeSet.always.take(
                    at('2026-03-28T00:00Z'),
                    Temporal.Duration.from('P2D'),
                    far,
                ),
            ).toEqual([iv('2026-03-28T00:00Z', '2026-03-30T00:00Z')]));
        test('take joins Intervals across chunk boundaries', () =>
            expect(
                TimeSet.always.take(
                    at('2026-01-01T00:00Z'),
                    Temporal.Duration.from('P100D'),
                    far,
                ),
            ).toEqual([iv('2026-01-01T00:00Z', '2026-04-11T00:00Z')]));
        test('measure and take are exact beyond 104 days', () => {
            const from = at('2026-01-01T00:00Z');
            const to = at('2027-01-01T00:00:00.000000001Z');
            expect(TimeSet.always.measure(from, to).toString()).toBe(
                'P365DT0.000000001S',
            );
            expect(
                TimeSet.always.take(
                    from,
                    Temporal.Duration.from({ days: 300, nanoseconds: 1 }),
                    far,
                ),
            ).toEqual([
                { start: from, end: at('2026-10-28T00:00:00.000000001Z') },
            ]);
        });
        test.each([
            [200, '2026-07-20T00:00:00.000000001Z'],
            [400, '2027-02-05T00:00:00.000000001Z'],
        ])('take of %i days and 1 ns is exact', (days, end) =>
            expect(
                TimeSet.always.take(
                    at('2026-01-01T00:00Z'),
                    Temporal.Duration.from({ days, nanoseconds: 1 }),
                    far,
                ),
            ).toEqual([{ start: at('2026-01-01T00:00Z'), end: at(end) }]),
        );
        test('take of nothing is empty', () =>
            expect(office.take(at('2026-12-07T00:00Z'), hours(0), far)).toEqual(
                [],
            ));
        test('take fills the limit exactly', () =>
            expect(
                TimeSet.always.take(
                    at('2026-01-01T00:00Z'),
                    hours(48),
                    at('2026-01-03T00:00Z'),
                ),
            ).toEqual([iv('2026-01-01T00:00Z', '2026-01-03T00:00Z')]));
    });
});

describe('TimeSet.takeBefore', () => {
    const hours = (n) => Temporal.Duration.from({ hours: n });
    const early = at('2016-12-07T00:00Z');
    const workdays = ['mon', 'tue', 'wed', 'thu', 'fri'];
    const weekdays = TimeSet.weekly(
        Object.fromEntries(workdays.map((day) => [day, [['09:00', '17:00']]])),
        'UTC',
    );

    test('always fills backwards from the end', () =>
        expect(
            TimeSet.always.takeBefore(at('2026-12-07T12:00Z'), hours(8), early),
        ).toEqual([iv('2026-12-07T04:00Z', '2026-12-07T12:00Z')]));
    test('weekly splits at gaps and keeps ascending order', () =>
        expect(
            weekdays.takeBefore(at('2026-12-07T11:00Z'), hours(10), early),
        ).toEqual([
            iv('2026-12-04T09:00Z', '2026-12-04T17:00Z'),
            iv('2026-12-07T09:00Z', '2026-12-07T11:00Z'),
        ]));
    test('an end in unavailable time ends at the previous Interval', () =>
        expect(
            weekdays.takeBefore(at('2026-12-05T12:00Z'), hours(2), early),
        ).toEqual([iv('2026-12-04T15:00Z', '2026-12-04T17:00Z')]));
    test('returns null when it does not fit', () => {
        expect(
            TimeSet.never.takeBefore(at('2026-01-01T00:00Z'), hours(1), early),
        ).toBeNull();
        expect(
            TimeSet.always.takeBefore(
                at('2026-01-01T12:00Z'),
                hours(8),
                at('2026-01-01T06:00Z'),
            ),
        ).toBeNull();
    });
    test('a zero amount takes nothing', () =>
        expect(
            TimeSet.always.takeBefore(at('2026-01-01T00:00Z'), hours(0), early),
        ).toEqual([]));
    test('fills the limit exactly', () =>
        expect(
            TimeSet.always.takeBefore(
                at('2026-01-03T00:00Z'),
                hours(48),
                at('2026-01-01T00:00Z'),
            ),
        ).toEqual([iv('2026-01-01T00:00Z', '2026-01-03T00:00Z')]));
    test('joins Intervals across chunk boundaries', () =>
        expect(
            TimeSet.always.takeBefore(
                at('2026-04-11T00:00Z'),
                Temporal.Duration.from('P100D'),
                early,
            ),
        ).toEqual([iv('2026-01-01T00:00Z', '2026-04-11T00:00Z')]));
    test('works far from the epoch', () =>
        expect(
            TimeSet.always.takeBefore(
                at('2500-01-01T00:00Z'),
                hours(5),
                at('2400-01-01T00:00Z'),
            ),
        ).toEqual([iv('2499-12-31T19:00Z', '2500-01-01T00:00Z')]));
    test('is the exact inverse of take for always', () => {
        const end = at('2026-07-20T00:00:00.000000001Z');
        const amount = Temporal.Duration.from({ days: 200, nanoseconds: 1 });
        const [first] = TimeSet.always.takeBefore(end, amount, early);
        expect(
            TimeSet.always.take(first.start, amount, at('2036-12-07T00:00Z')),
        ).toEqual([{ start: first.start, end }]);
    });
});

describe('TimeSet.period', () => {
    const weekdays = TimeSet.weekly({ mon: [['09:00', '17:00']] }, 'UTC');

    test('is zero for always and never, a week for weekly sets', () => {
        expect(TimeSet.always.period.sign).toBe(0);
        expect(TimeSet.never.period.sign).toBe(0);
        expect(weekdays.period.total('hours')).toBe(168);
        expect(
            weekdays
                .union(TimeSet.always)
                .difference(weekdays)
                .period.total('hours'),
        ).toBe(168);
    });

    test('is null with explicit Intervals', () => {
        expect(A.period).toBeNull();
        expect(weekdays.difference(A).period).toBeNull();
    });
});
