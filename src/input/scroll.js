import { $ } from '../render/svg_utils';

/**
 * Keeps the chart in step with horizontal scrolling: the grid buffer, the
 * current major label, the adjust button and bar labels.
 * @param {Chart} chart
 */
export function bindScroll(chart) {
    const container = chart.$container;

    let frame = null;
    $.on(container, 'scroll', () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = null;
            chart.updateBuffer();
        });
    });

    let lastScrollLeftPx = 0;
    $.on(container, 'scroll', () => {
        const dPx = container.scrollLeft - lastScrollLeftPx;
        lastScrollLeftPx = container.scrollLeft;
        chart.updateCurrentMajorLabel();
        chart.updateAdjust();
        chart.moveLabels(dPx);
    });

    $.on(container, 'click', '.adjust', () => {
        if (chart.adjustTargetPx === null) return;
        container.scrollTo({ left: chart.adjustTargetPx, behavior: 'smooth' });
    });
}
