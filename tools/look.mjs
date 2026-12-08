#!/usr/bin/env node
// Looks at the demo in headless Vivaldi: screenshots of each chart, layout
// checks, and optional drag probes. Needs the dev server (`pnpm host`).
//
//   node tools/look.mjs [--url URL] [--out DIR] [--chart ID]... [--drags] [--shots] [--shift]
//
// --drags   drags every handle and bar body both ways and reports elements
//           that move against the pointer or far faster than it
// --shots   with --drags, saves a screenshot in the middle of every drag
// --shift   with --drags, holds Shift (the limit modifier) during every drag
//
// Exits 1 when a check fails.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BROWSER = process.env.LOOK_BROWSER ?? '/opt/vivaldi/vivaldi-bin';
const PORT = 9333;
const STARTUP_MS = 8000;
const VIEWPORT = { width: 1600, height: 1000 };
const DRAG_PX = 60;
const SETTLE_MS = 400;

const args = process.argv.slice(2);
const option = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
};
const url = option('--url', 'http://localhost:5173/');
const out = option('--out', join(tmpdir(), 'gantt-look'));
const charts = args.flatMap((a, i) => (args[i - 1] === '--chart' ? [a] : []));
const probeDrags = args.includes('--drags');
const dragShots = args.includes('--shots');
const shiftDrags = args.includes('--shift');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Runs in the page: layout problems a person would see, as strings.
function layoutIssues(chartIds) {
    const issues = [];
    const inside = (p, r, inset) =>
        p.x > r.left + inset &&
        p.x < r.right - inset &&
        p.y > r.top + inset &&
        p.y < r.bottom - inset;
    const shown = (el) => {
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
    };
    // The drawn points of a path up to the arrowhead (the first `m`), in
    // client coordinates; arcs are taken as straight lines.
    const pathPoints = (path) => {
        const matrix = path.getScreenCTM();
        const tokens =
            path.getAttribute('d').match(/[a-zA-Z]|-?[\d.]+(?:e-?\d+)?/g) ?? [];
        const points = [];
        let x = 0;
        let y = 0;
        let i = 0;
        const num = () => Number(tokens[i++]);
        while (i < tokens.length) {
            const command = tokens[i++];
            if (command === 'm' && points.length) break;
            if (command === 'M' || command === 'L') [x, y] = [num(), num()];
            else if (command === 'm' || command === 'l')
                [x, y] = [x + num(), y + num()];
            else if (command === 'H') x = num();
            else if (command === 'h') x += num();
            else if (command === 'V') y = num();
            else if (command === 'v') y += num();
            else if (command === 'a') {
                i += 5;
                [x, y] = [x + num(), y + num()];
            } else if (command === 'A') {
                i += 5;
                [x, y] = [num(), num()];
            } else continue;
            points.push(new DOMPoint(x, y).matrixTransform(matrix));
        }
        return points;
    };
    const sample = (points, step = 2) => {
        const samples = [];
        for (let k = 1; k < points.length; k++) {
            const [a, b] = [points[k - 1], points[k]];
            const n = Math.max(
                1,
                Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step),
            );
            for (let s = 0; s <= n; s++)
                samples.push({
                    x: a.x + ((b.x - a.x) * s) / n,
                    y: a.y + ((b.y - a.y) * s) / n,
                });
        }
        return samples;
    };
    for (const chart of document.querySelectorAll('.chart')) {
        if (chartIds.length && !chartIds.includes(chart.id)) continue;
        const wrappers = new Map(
            [...chart.querySelectorAll('.bar-wrapper')].map((w) => [
                w.dataset.id,
                w,
            ]),
        );
        const barRect = (id) =>
            wrappers.get(id)?.querySelector('.bar')?.getBoundingClientRect();
        for (const [id, wrapper] of wrappers) {
            const where = `${chart.id}/${id}`;
            const handles = [...wrapper.querySelectorAll('.handle')].filter(
                shown,
            );
            for (let a = 0; a < handles.length; a++)
                for (let b = a + 1; b < handles.length; b++) {
                    const [ra, rb] = [handles[a], handles[b]].map((h) =>
                        h.getBoundingClientRect(),
                    );
                    const overlap =
                        Math.min(ra.right, rb.right) -
                        Math.max(ra.left, rb.left);
                    if (overlap > 0.5)
                        issues.push(
                            `${where}: handles overlap (${handles[a].classList} / ${handles[b].classList}, ${overlap.toFixed(1)}px)`,
                        );
                }
            const bar = barRect(id);
            for (const group of wrapper.querySelectorAll('.offset-bar-group')) {
                const offset = group
                    .querySelector('.offset-bar')
                    .getBoundingClientRect();
                const off =
                    group.dataset.side === 'start'
                        ? offset.right - bar.left
                        : offset.left - bar.right;
                if (Math.abs(off) > 1.5)
                    issues.push(
                        `${where}: ${group.dataset.side} offset bar is ${off.toFixed(1)}px off the bar's edge`,
                    );
            }
        }
        // Names drawn outside their bar, which nothing else may cover.
        const outsideLabels = [...chart.querySelectorAll('.bar-label.big')].map(
            (label) => ({
                id: label.closest('.bar-wrapper').dataset.id,
                rect: label.getBoundingClientRect(),
            }),
        );
        const overlaps = (a, b) =>
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        for (const offset of chart.querySelectorAll('.offset-bar')) {
            const rect = offset.getBoundingClientRect();
            for (const label of outsideLabels)
                if (overlaps(rect, label.rect))
                    issues.push(
                        `${chart.id}: an offset bar of ${offset.closest('.bar-wrapper').dataset.id} covers the name of ${label.id}`,
                    );
        }
        for (const path of chart.querySelectorAll('.arrow path')) {
            const { from, to } = path.dataset;
            const points = pathPoints(path);
            if (points.length < 2) continue;
            const samples = sample(points);
            for (const id of new Set([from, to])) {
                const rect = barRect(id);
                if (!rect) continue;
                if (samples.some((p) => inside(p, rect, 2)))
                    issues.push(
                        `${chart.id}: arrow ${from}→${to} runs inside ${id}`,
                    );
            }
            for (const label of outsideLabels)
                if (samples.some((p) => inside(p, label.rect, 1)))
                    issues.push(
                        `${chart.id}: arrow ${from}→${to} crosses the name of ${label.id}`,
                    );
        }
    }
    return issues;
}

// Runs in the page: the probes for --drags, with the selector to find each
// grabbed element again after a redraw.
function dragTargets(chartIds) {
    const targets = [];
    for (const chart of document.querySelectorAll('.chart')) {
        if (chartIds.length && !chartIds.includes(chart.id)) continue;
        for (const wrapper of chart.querySelectorAll('.bar-wrapper')) {
            const base = `#${CSS.escape(chart.id)} .bar-wrapper[data-id="${CSS.escape(wrapper.dataset.id)}"]`;
            for (const handle of wrapper.querySelectorAll('.handle')) {
                if (getComputedStyle(handle).visibility === 'hidden') continue;
                const kind = [...handle.classList]
                    .filter((c) => c !== 'handle')
                    .join('.');
                const keys = ['side', 'ref']
                    .filter((k) => handle.dataset[k])
                    .map((k) => `[data-${k}="${handle.dataset[k]}"]`)
                    .join('');
                targets.push({
                    chart: chart.id,
                    id: wrapper.dataset.id,
                    kind,
                    selector: `${base} .handle.${kind}${keys}`,
                });
            }
            if (!wrapper.querySelector('.bar.group-bar'))
                targets.push({
                    chart: chart.id,
                    id: wrapper.dataset.id,
                    kind: 'move',
                    selector: `${base} .bar`,
                });
        }
    }
    return targets;
}

const profile = mkdtempSync(join(tmpdir(), 'look-profile-'));
const browser = spawn(
    BROWSER,
    [
        '--headless=new',
        `--user-data-dir=${profile}`,
        `--remote-debugging-port=${PORT}`,
        `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
        'about:blank',
    ],
    { stdio: 'ignore' },
);
const browserExit = new Promise((resolve) => browser.on('exit', resolve));

async function shutdown(code) {
    browser.kill();
    await browserExit;
    rmSync(profile, { recursive: true, force: true });
    process.exit(code);
}

// Attached to too early, the page never answers: 3 s was once enough on
// this machine, now 8 s is. The run limit below ends a run that still hangs.
async function connect() {
    await sleep(STARTUP_MS);
    const list = await (
        await fetch(`http://127.0.0.1:${PORT}/json/list`)
    ).json();
    const page =
        list.find((t) => t.type === 'page' && t.url === 'about:blank') ??
        list.find((t) => t.type === 'page');
    const target = await attach(page.webSocketDebuggerUrl);
    await target.send('Runtime.enable');
    return target;
}

async function attach(webSocketDebuggerUrl) {
    const socket = new WebSocket(webSocketDebuggerUrl);
    await new Promise((resolve) => socket.addEventListener('open', resolve));
    let nextId = 1;
    const pending = new Map();
    const listeners = [];
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.id && pending.has(message.id)) {
            const { resolve, reject } = pending.get(message.id);
            pending.delete(message.id);
            if (message.error) reject(new Error(message.error.message));
            else resolve(message.result);
        } else for (const listener of listeners) listener(message);
    });
    const send = (method, params = {}) =>
        new Promise((resolve, reject) => {
            const id = nextId++;
            pending.set(id, { resolve, reject });
            socket.send(JSON.stringify({ id, method, params }));
        });
    return { send, onEvent: (fn) => listeners.push(fn) };
}

async function main() {
    mkdirSync(out, { recursive: true });
    const { send, onEvent } = await connect();
    const errors = [];
    onEvent(({ method, params }) => {
        if (method === 'Runtime.exceptionThrown')
            errors.push(
                params.exceptionDetails.exception?.description ??
                    params.exceptionDetails.text,
            );
        if (method === 'Runtime.consoleAPICalled' && params.type === 'error')
            errors.push(
                params.args.map((a) => a.value ?? a.description).join(' '),
            );
    });
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', {
        ...VIEWPORT,
        deviceScaleFactor: 1,
        mobile: false,
    });
    await send('Page.navigate', { url });
    await sleep(2000);

    const evaluate = async (fn, ...params) => {
        const { result, exceptionDetails } = await send('Runtime.evaluate', {
            expression: `(${fn})(...${JSON.stringify(params)})`,
            returnByValue: true,
            awaitPromise: true,
        });
        if (exceptionDetails)
            throw new Error(
                exceptionDetails.exception?.description ??
                    exceptionDetails.text,
            );
        return result.value;
    };
    const shoot = async (file, selector) => {
        const clip = await evaluate((sel) => {
            const r = document.querySelector(sel).getBoundingClientRect();
            return {
                x: r.left + scrollX,
                y: r.top + scrollY,
                width: r.width,
                height: r.height,
                scale: 1,
            };
        }, selector);
        const { data } = await send('Page.captureScreenshot', {
            clip,
            captureBeyondViewport: true,
        });
        writeFileSync(join(out, file), Buffer.from(data, 'base64'));
    };
    const mouse = (type, x, y) =>
        send('Input.dispatchMouseEvent', {
            type,
            x,
            y,
            button: 'left',
            buttons: type === 'mouseReleased' ? 0 : 1,
            clickCount: 1,
            modifiers: shiftDrags ? 8 : 0,
        });

    const failures = [];
    const ids = await evaluate(
        (only) =>
            [...document.querySelectorAll('.chart')]
                .map((c) => c.id)
                .filter((id) => !only.length || only.includes(id)),
        charts,
    );
    for (const id of ids) await shoot(`${id}.png`, `section:has(> #${id})`);
    failures.push(...(await evaluate(layoutIssues, charts)));

    if (probeDrags) {
        const targets = await evaluate(dragTargets, charts);
        // The centre of the grabbed element, scrolled into view; for a bar body
        // a point that no handle covers.
        const grabPoint = (selector, isMove) =>
            evaluate(
                (sel, move) => {
                    const el = document.querySelector(sel);
                    if (!el) return null;
                    el.scrollIntoView({ block: 'center', inline: 'center' });
                    const r = el.getBoundingClientRect();
                    // Positions are read against the chart, so a scroll does not count as a move.
                    const origin =
                        el.ownerSVGElement.getBoundingClientRect().left;
                    const y = r.top + r.height / 2;
                    if (!move)
                        return {
                            x: r.left + r.width / 2,
                            y,
                            at: r.left + r.width / 2 - origin,
                        };
                    for (const f of [0.5, 0.35, 0.65, 0.2, 0.8]) {
                        const x = r.left + r.width * f;
                        if (
                            !document.elementFromPoint(x, y)?.closest('.handle')
                        )
                            return { x, y, at: r.left - origin };
                    }
                    return null;
                },
                selector,
                isMove,
            );
        const position = (selector, isMove) =>
            evaluate(
                (sel, move) => {
                    const el = document.querySelector(sel);
                    if (!el) return null;
                    const r = el.getBoundingClientRect();
                    const origin =
                        el.ownerSVGElement.getBoundingClientRect().left;
                    return (move ? r.left : r.left + r.width / 2) - origin;
                },
                selector,
                isMove,
            );
        for (const target of targets) {
            const isMove = target.kind === 'move';
            for (const dx of [DRAG_PX, -DRAG_PX]) {
                const grab = await grabPoint(target.selector, isMove);
                if (!grab) continue;
                await mouse('mouseMoved', grab.x, grab.y);
                await mouse('mousePressed', grab.x, grab.y);
                for (let k = 1; k <= 6; k++)
                    await mouse('mouseMoved', grab.x + (dx * k) / 6, grab.y);
                await sleep(SETTLE_MS);
                const at = await position(target.selector, isMove);
                const name = `${target.chart}/${target.id} ${target.kind} ${dx > 0 ? '→' : '←'}`;
                if (dragShots)
                    await shoot(
                        `drag-${target.chart}-${target.id}-${target.kind}-${dx > 0 ? 'right' : 'left'}.png`,
                        `section:has(> #${target.chart})`,
                    );
                for (let k = 5; k >= 0; k--)
                    await mouse('mouseMoved', grab.x + (dx * k) / 6, grab.y);
                await mouse('mouseReleased', grab.x, grab.y);
                await sleep(SETTLE_MS);
                if (at === null) {
                    failures.push(
                        `${name}: grabbed element gone during the drag`,
                    );
                    continue;
                }
                const moved = at - grab.at;
                if (Math.sign(moved) === -Math.sign(dx) && Math.abs(moved) > 1)
                    failures.push(
                        `${name}: moves against the pointer (${moved.toFixed(1)}px)`,
                    );
                else if (Math.abs(moved) > 1.5 * DRAG_PX + 2)
                    failures.push(
                        `${name}: moves ${(Math.abs(moved) / DRAG_PX).toFixed(1)}× as far as the pointer`,
                    );
                const back = await position(target.selector, isMove);
                if (back !== null && Math.abs(back - grab.at) > 1)
                    failures.push(
                        `${name}: not back where it was after returning (${(back - grab.at).toFixed(1)}px)`,
                    );
            }
        }
        console.log(`probed ${targets.length} drag targets both ways`);
    }

    failures.push(...errors.map((e) => `console: ${e}`));
    console.log(
        `screenshots in ${out}: ${ids.map((id) => `${id}.png`).join(' ')}`,
    );
    console.log(failures.length ? failures.join('\n') : 'no issues');
    return failures.length ? 1 : 0;
}

// A stalled browser would otherwise keep the run waiting forever.
const RUN_LIMIT_MS = 10 * 60_000;
setTimeout(() => {
    console.error(`look: no result after ${RUN_LIMIT_MS / 60_000} min`);
    shutdown(2);
}, RUN_LIMIT_MS).unref();

main().then(shutdown, async (error) => {
    console.error(error);
    await shutdown(2);
});
