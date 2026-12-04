import { describe, expect, test } from 'vitest';
import Tasks from '../src/tasks.js';

function loadTask(spec) {
    const tasks = new Tasks();
    tasks.load([{ id: 't', name: 't', ...spec }]);
    return tasks.get('t');
}

describe('task end from duration', () => {
    test.each([
        ['6d', '2026-03-08T10:00:00Z'],
        ['PT3H', '2026-03-02T13:00:00Z'],
        ['1d 2h', '2026-03-03T12:00:00Z'],
        ['1m', '2026-04-02T10:00:00Z'],
    ])('%s', (duration, expected) => {
        const task = loadTask({ start: '2026-03-02 10:00', duration });
        expect(task.end.toString()).toBe(expected);
    });

    test('date-only start: duration is exact', () => {
        const task = loadTask({ start: '2026-03-02', duration: '6d' });
        expect(task.end.toString()).toBe('2026-03-08T00:00:00Z');
    });
});

describe('task end given explicitly', () => {
    test('date-only end covers the whole day', () => {
        const task = loadTask({ start: '2026-03-02', end: '2026-03-07' });
        expect(task.end.toString()).toBe('2026-03-08T00:00:00Z');
    });

    test('end with time is exact', () => {
        const task = loadTask({ start: '2026-03-02', end: '2026-03-07 12:00' });
        expect(task.end.toString()).toBe('2026-03-07T12:00:00Z');
    });

    test('date-only end agrees with the matching duration', () => {
        const task = loadTask({
            start: '2026-03-02',
            end: '2026-03-07',
            duration: '6d',
        });
        expect(task?.end.toString()).toBe('2026-03-08T00:00:00Z');
    });
});
