import {
    toPlainDateTime,
    ensureInstant,
    add,
    format,
    formatDatetime,
    formatDuration,
    durationBetween,
} from '../time/temporal_utils';
import { scheduledEnd, scheduledStart } from '../core/index.js';

function getDecade(instant, timeZone) {
    const pdt = toPlainDateTime(ensureInstant(instant, timeZone), timeZone);
    const year = pdt.year;
    return year - (year % 10) + '';
}

function formatWeek(instant, lastInstant, lang, timeZone) {
    const pdt = toPlainDateTime(ensureInstant(instant, timeZone), timeZone);
    let endOfWeek = add(instant, 6, 'day', timeZone);
    const endPdt = toPlainDateTime(endOfWeek, timeZone);
    let endFormat = endPdt.month !== pdt.month ? 'D MMM' : 'D';
    let beginFormat =
        !lastInstant ||
        toPlainDateTime(ensureInstant(lastInstant, timeZone), timeZone)
            .month !== pdt.month
            ? 'D MMM'
            : 'D';
    return `${format(instant, beginFormat, lang, timeZone)} - ${format(endOfWeek, endFormat, lang, timeZone)}`;
}

const DEFAULT_VIEW_MODES = [
    {
        name: 'Hour',
        step: '1h',
        date_format: 'YYYY-MM-DD HH:',
        minor_label: 'HH',
        major_label: (instant, lastInstant, lang, timeZone) => {
            const pdt = toPlainDateTime(
                ensureInstant(instant, timeZone),
                timeZone,
            );
            const lastPdt = lastInstant
                ? toPlainDateTime(
                      ensureInstant(lastInstant, timeZone),
                      timeZone,
                  )
                : null;
            return !lastPdt || pdt.day !== lastPdt.day
                ? format(instant, 'D MMMM', lang, timeZone)
                : '';
        },
        major_label_frequency: 24,
    },
    {
        name: 'Quarter Day',
        step: '6h',
        date_format: 'YYYY-MM-DD HH:',
        minor_label: 'HH',
        major_label: (instant, lastInstant, lang, timeZone) => {
            const pdt = toPlainDateTime(
                ensureInstant(instant, timeZone),
                timeZone,
            );
            const lastPdt = lastInstant
                ? toPlainDateTime(
                      ensureInstant(lastInstant, timeZone),
                      timeZone,
                  )
                : null;
            return !lastPdt || pdt.day !== lastPdt.day
                ? format(instant, 'D MMM', lang, timeZone)
                : '';
        },
        major_label_frequency: 4,
    },
    {
        name: 'Half Day',
        step: '12h',
        date_format: 'YYYY-MM-DD HH:',
        minor_label: 'HH',
        major_label: (instant, lastInstant, lang, timeZone) => {
            const pdt = toPlainDateTime(
                ensureInstant(instant, timeZone),
                timeZone,
            );
            const lastPdt = lastInstant
                ? toPlainDateTime(
                      ensureInstant(lastInstant, timeZone),
                      timeZone,
                  )
                : null;
            return !lastPdt || pdt.day !== lastPdt.day
                ? !lastPdt || pdt.month !== lastPdt.month
                    ? format(instant, 'D MMM', lang, timeZone)
                    : format(instant, 'D', lang, timeZone)
                : '';
        },
        major_label_frequency: 2,
    },
    {
        name: 'Day',
        step: '1d',
        date_format: 'YYYY-MM-DD',
        minor_label: (instant, lastInstant, lang, timeZone) => {
            const pdt = toPlainDateTime(
                ensureInstant(instant, timeZone),
                timeZone,
            );
            const lastPdt = lastInstant
                ? toPlainDateTime(
                      ensureInstant(lastInstant, timeZone),
                      timeZone,
                  )
                : null;
            return !lastPdt || pdt.day !== lastPdt.day
                ? format(instant, 'D', lang, timeZone)
                : '';
        },
        major_label: (instant, lastInstant, lang, timeZone) => {
            const pdt = toPlainDateTime(
                ensureInstant(instant, timeZone),
                timeZone,
            );
            const lastPdt = lastInstant
                ? toPlainDateTime(
                      ensureInstant(lastInstant, timeZone),
                      timeZone,
                  )
                : null;
            return !lastPdt || pdt.month !== lastPdt.month
                ? format(instant, 'MMMM', lang, timeZone)
                : '';
        },
        thick_line: (instant, timeZone) => {
            const pdt = toPlainDateTime(
                ensureInstant(instant, timeZone),
                timeZone,
            );
            return pdt.dayOfWeek === 1; // Monday
        },
    },
    {
        name: 'Week',
        step: '7d',
        date_format: 'YYYY-MM-DD',
        column_width: 140,
        minor_label: formatWeek,
        major_label: (instant, lastInstant, lang, timeZone) => {
            const pdt = toPlainDateTime(
                ensureInstant(instant, timeZone),
                timeZone,
            );
            const lastPdt = lastInstant
                ? toPlainDateTime(
                      ensureInstant(lastInstant, timeZone),
                      timeZone,
                  )
                : null;
            return !lastPdt || pdt.month !== lastPdt.month
                ? format(instant, 'MMMM', lang, timeZone)
                : '';
        },
        thick_line: (instant, timeZone) => {
            const pdt = toPlainDateTime(
                ensureInstant(instant, timeZone),
                timeZone,
            );
            return pdt.day >= 1 && pdt.day <= 7;
        },
        major_label_frequency: 4,
    },
    {
        name: 'Month',
        step: '1m',
        column_width: 120,
        date_format: 'YYYY-MM',
        minor_label: 'MMMM',
        major_label: (instant, lastInstant, lang, timeZone) => {
            const pdt = toPlainDateTime(
                ensureInstant(instant, timeZone),
                timeZone,
            );
            const lastPdt = lastInstant
                ? toPlainDateTime(
                      ensureInstant(lastInstant, timeZone),
                      timeZone,
                  )
                : null;
            return !lastPdt || pdt.year !== lastPdt.year
                ? format(instant, 'YYYY', lang, timeZone)
                : '';
        },
        thick_line: (instant, timeZone) => {
            const pdt = toPlainDateTime(
                ensureInstant(instant, timeZone),
                timeZone,
            );
            return pdt.month % 3 === 0;
        },
        snap_at: '7d',
    },
    {
        name: 'Year',
        step: '1y',
        column_width: 120,
        date_format: 'YYYY',
        major_label: (instant, lastInstant, _lang, timeZone) =>
            !lastInstant ||
            getDecade(instant, timeZone) !== getDecade(lastInstant, timeZone)
                ? getDecade(instant, timeZone)
                : '',
        minor_label: 'YYYY',
        snap_at: '30d',
    },
];

const DEFAULT_OPTIONS = {
    arrow_curve: 5,
    auto_move_label: false,
    bar_corner_radius: 3,
    bar_height: 30,
    container_height: 'auto',
    column_width: null,
    date_format: 'YYYY-MM-DD HH:mm',
    date_labels_major_height: 45,
    date_labels_minor_height: 30,
    snap_at: null,
    bounds: null, // null = infinite scrolling; use { min: '-2d', max: '+5d' } for relative bounds
    holidays: { 'var(--g-weekend-highlight-color)': 'weekend' },
    ignore: [],
    language: 'en',
    lines: 'both',
    padding: 18,
    popup: (ctx) => {
        const { entry } = ctx;
        const start = scheduledStart(entry);
        const end = scheduledEnd(entry);
        ctx.set_title(entry.name);
        ctx.set_subtitle('');

        const datetimeFormat = {
            timeZone: ctx.chart.timeZone,
            lang: ctx.chart.options.language,
            showMilliseconds: false,
            maxTimeUnits: 3,
        };
        const { timeZone } = ctx.chart;
        const duration = formatDuration(durationBetween(start, end, timeZone), {
            showMilliseconds: false,
            maxUnits: 4,
        });

        ctx.set_details(
            `<strong>Start:</strong> ${formatDatetime(start, datetimeFormat)}<br/>` +
                `<strong>End:</strong> ${formatDatetime(end, datetimeFormat)}<br/>` +
                `<strong>Duration:</strong> ${duration}<br/>` +
                `<strong>Progress:</strong> ${Math.floor(entry.progress * 100) / 100}%`,
        );
    },
    popup_on: 'click',
    readonly_progress: false,
    readonly_dates: false,
    readonly: false,
    scroll_to: 'today',
    show_expected_progress: false,
    today_button: true,
    view_mode: 'Day',
    view_mode_select: false,
    view_modes: DEFAULT_VIEW_MODES,
    is_weekend: (instant, timeZone) => {
        const pdt = toPlainDateTime(ensureInstant(instant, timeZone), timeZone);
        return pdt.dayOfWeek === 6 || pdt.dayOfWeek === 7;
    },
};

export { DEFAULT_OPTIONS, DEFAULT_VIEW_MODES };
