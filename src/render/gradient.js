import { createSVG } from './svg_utils';

let nextGradientId = 0;

/**
 * A `linearGradient` with `attrs` in a `defs` appended to `parent`, with a
 * stop per `{ offset, class, opacity }`; stop colours come from the CSS
 * classes. Returns the gradient and the `url(#…)` that paints with it.
 */
export function createGradient(parent, attrs, stops) {
    const defs = createSVG('defs', { append_to: parent });
    const gradient = createSVG('linearGradient', {
        id: `gradient-${nextGradientId++}`,
        ...attrs,
        append_to: defs,
    });
    for (const { offset, class: className, opacity = 1 } of stops)
        createSVG('stop', {
            offset,
            class: className,
            'stop-opacity': opacity,
            append_to: gradient,
        });
    return { gradient, url: `url(#${gradient.id})` };
}
