#!/usr/bin/env node
// autoplay.mjs — run the autoplay headless (plans/quest1-autoplay.md §5.1).
//
//   node tools/autoplay.mjs [--seed=1] [--script=car|quest|sneak|loops|game] [--repeat=1] [--jitter] [--clock=real] [--json] [--timeout=120000]
//   node tools/autoplay.mjs --check | --write          quest, sneak, loops and game against tools/autoplay-golden.json
//   node tools/autoplay.mjs --script=quest --speed=3 --gif=run.gif [--frameMs=250]
//   node tools/autoplay.mjs --script=loops --break=player.gold    spoil a save field across the
//                                                                  reload: the run must fail
//
// Serves game/ itself, drives the installed Chrome over the DevTools protocol
// (Node's built-in WebSocket — no dependencies), and prints one line per run.
// With --repeat, every run of the seed must end in the same state. --speed
// paces game time to N x real time (0, the default, is as fast as it goes);
// a --gif needs a watchable speed or the frames skip the story.
// Exit: 0 ok · 1 a run failed, drifted or did not finish · 2 runs of one seed disagreed · 3 no Chrome.

import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffSpirits, describeDiff } from '../game/spirits.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'game');
const MIME = {
    '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css',
    '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.webmanifest': 'application/manifest+json',
    '.ico': 'image/x-icon', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
    const o = { seed: 1, script: 'car', repeat: 1, jitter: false, clock: 'virtual', json: false, timeout: 120000,
                speed: 0, check: false, write: false, gif: null, frameMs: 250, break: null };
    for (const a of argv) {
        const [k, v] = a.replace(/^--/, '').split('=');
        if (k === 'seed') o.seedGiven = true;
        if (['seed', 'repeat', 'timeout', 'speed', 'frameMs'].includes(k)) o[k] = Number(v);
        else if (k === 'script' || k === 'clock' || k === 'gif' || k === 'break') o[k] = v;
        else if (k === 'jitter' || k === 'json' || k === 'check' || k === 'write') o[k] = true;
        else throw new Error(`unknown option ${a}`);
    }
    return o;
}

function serve() {
    const server = http.createServer(async (req, res) => {
        let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (rel.endsWith('/')) rel += 'index.html';
        const file = path.join(ROOT, rel);
        if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
        try {
            const body = await readFile(file);
            res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
            res.end(body);
        } catch {
            res.writeHead(404).end();
        }
    });
    return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

const CHROMES = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    // A cloud container's Playwright Chromium (PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers).
    ...playwrightChromes(process.env.PLAYWRIGHT_BROWSERS_PATH),
].filter(Boolean);

function playwrightChromes(root) {
    if (!root || !existsSync(root)) return [];
    return readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()
        .map((d) => path.join(root, d, 'chrome-linux', 'chrome'));
}

async function launchChrome() {
    const exe = CHROMES.find((p) => existsSync(p));
    if (!exe) return null;
    const profile = await mkdtemp(path.join(tmpdir(), 'vt-autoplay-'));
    const proc = spawn(exe, [
        '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
        '--no-first-run', '--no-default-browser-check', '--mute-audio', '--window-size=1280,900',
        // Chrome will not start as root with its sandbox on — the case in a cloud container.
        ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
        'about:blank',
    ], { stdio: 'ignore' });
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 300; i++) {
        let port = 0;
        // On Windows the file can be locked while Chrome writes it (EBUSY): not ready yet.
        try { port = existsSync(portFile) ? Number(readFileSync(portFile, 'utf8').split('\n')[0]) : 0; } catch { /* retry */ }
        if (port > 0) return { proc, profile, port };
        await sleep(50);
    }
    killTree(proc);
    throw new Error('Chrome never opened its DevTools port');
}

// Chrome is a process tree; on Windows, killing the parent leaves children
// holding the profile directory open.
function killTree(proc) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else proc.kill('SIGKILL');
}

async function connect(port) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find((t) => t.type === 'page');
    if (!page) throw new Error('Chrome has no page to drive');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let id = 0;
    const waiting = new Map();
    const listeners = new Set();
    ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.id && waiting.has(msg.id)) {
            const { resolve, reject } = waiting.get(msg.id);
            waiting.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
        } else {
            for (const l of listeners) l(msg);
        }
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const i = ++id;
        waiting.set(i, { resolve, reject });
        ws.send(JSON.stringify({ id: i, method, params }));
    });
    const once = (method) => new Promise((resolve) => {
        const l = (m) => { if (m.method === method) { listeners.delete(l); resolve(m.params); } };
        listeners.add(l);
    });
    return { send, once, on: (l) => listeners.add(l), close: () => ws.close() };
}

// What the player carries out of the Sewer (plans/ho2-sewer-haul-record.md). Watching
// only: this wraps the game's map change to note the bag and the gold the moment
// before the player leaves a sewer map for any other, and runs the original
// untouched, so a run plays exactly as it did. The bag is written as the loops
// run's `end` writes it (a stack as "id xN", slot order).
const SEWER_WATCH = `(() => {
    const exits = (window.__sewerExits = []);
    let game;
    Object.defineProperty(window, '__game', {
        configurable: true,
        get: () => game,
        set: (g) => {
            game = g;
            if (!g || typeof g._loadMap !== 'function') return;
            const load = g._loadMap;
            g._loadMap = function (url, ...rest) {
                const from = this._mapUrl;
                if (from && /^sewer/.test(from) && !/^sewer/.test(url)) {
                    exits.push({
                        from, to: url,
                        bag: this.inventory.filter(Boolean).map((s) => (s.count > 1 ? s.itemDef.id + ' x' + s.count : s.itemDef.id)),
                        gold: this.gold,
                    });
                }
                return load.call(this, url, ...rest);
            };
        },
    });
})();`;

// A run whose script reloads the page (the loops run, plans/al2-loops-reload-continue.md)
// answers { reload: true } instead of a report. The driver reloads the page
// over the protocol, as a player presses F5, and waits on the next page's
// answer. The cap stops a run that keeps asking.
const MAX_RELOADS = 3;
const SHOT_WAIT_MS = 2000;

async function runOnce(cdp, base, o) {
    const q = new URLSearchParams({ autoplay: '1', seed: String(o.seed), script: o.script, driver: 'cdp' });
    if (o.clock === 'real') q.set('clock', 'real');
    if (o.jitter) q.set('jitter', '1');
    if (o.break) q.set('break', o.break);
    q.set('speed', String(o.speed));
    const loaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url: `${base}/?${q}` });
    await loaded;
    const answer = () => cdp.send('Runtime.evaluate', {
        expression: 'window.__autoplay ? window.__autoplay.done : { ok: false, reason: "boot.js never installed" }',
        awaitPromise: true, returnByValue: true,
    });
    const evaluation = (async () => {
        for (let reloads = 0; ; reloads++) {
            const out = await answer();
            if (!out.result?.value?.reload) return out;
            if (reloads >= MAX_RELOADS) return { result: { value: { ok: false, reason: `asked to reload more than ${MAX_RELOADS} times` } } };
            const next = cdp.once('Page.loadEventFired');
            await cdp.send('Page.reload', { ignoreCache: true });
            await next;
        }
    })();
    const frames = [];
    let capturing = !!o.gif;
    const capture = (async () => {
        while (capturing) {
            // A screenshot asked for while the page reloads can go unanswered;
            // give up on that frame rather than wait on it for ever.
            const shot = await Promise.race([
                cdp.send('Page.captureScreenshot', { format: 'png' }).catch(() => null),
                sleep(SHOT_WAIT_MS).then(() => null),
            ]);
            if (shot) frames.push(Buffer.from(shot.data, 'base64'));
            await sleep(o.frameMs);
        }
    })();
    const out = await Promise.race([evaluation, sleep(o.timeout).then(() => null)]);
    capturing = false;
    await capture;
    if (o.gif && frames.length) {
        const dir = await mkdtemp(path.join(tmpdir(), 'vt-frames-'));
        frames.forEach((f, i) => writeFileSync(path.join(dir, `f${String(i).padStart(5, '0')}.png`), f));
        const py = spawnSync('python', [path.resolve(ROOT, '..', 'tools', 'frames_to_gif.py'), dir, o.gif, String(o.frameMs)], { encoding: 'utf8' });
        process.stderr.write(py.stdout || py.stderr || '');
        await rm(dir, { recursive: true, force: true });
    }
    if (!out) return { ok: false, reason: `no result in ${o.timeout} ms` };
    if (out.exceptionDetails) return { ok: false, reason: out.exceptionDetails.text };
    const report = out.result.value;
    if (report && !report.reload) {
        const seen = await cdp.send('Runtime.evaluate', { expression: 'window.__sewerExits || []', returnByValue: true }).catch(() => null);
        report.sewerExits = seen?.result?.value || [];
    }
    return report;
}

function line(i, r) {
    const where = r.quest ? `quest ${r.quest.id}#${r.quest.stage} at ${r.at.map} ${r.at.x},${r.at.y}` : '';
    const time = r.virtualMs != null ? `virtual ${r.virtualMs} ms, real ${r.realMs} ms` : `real ${r.realMs} ms`;
    const head = `run ${i + 1}: ${r.ok ? 'ok  ' : 'FAIL'} seed ${r.seed} ${r.script} · ${where} · turn ${r.turn} · ${time} · ${r.fingerprint}`;
    const gp = (n) => `${n >= 0 ? '+' : ''}${n} gp`;
    // A quest stage carries the fight's whole score; a loops step only turns,
    // deaths and gold.
    const stages = (r.stages || []).map((s) => (s.hpLost === undefined
        ? `\n  ${s.id.padEnd(18)} ${String(s.turns).padStart(4)} turns · ${s.deaths} deaths · ${gp(s.gold)}`
        : `\n  ${s.id.padEnd(18)} ${String(s.turns).padStart(4)} turns · -${s.hpLost} hp · +${s.healed} hp · ${s.eats} eats · ${s.drinks ?? 0} drinks · ${s.attacks} hits · ${s.casts ?? 0} casts (${s.mpSpent ?? 0} mp) · ${s.throws ?? 0} throws · ${s.deaths} deaths · ${gp(s.gold)}`));
    const end = r.end ? `\n  end: wielding ${r.end.weapon} · ${r.end.gold} gp · bag [${r.end.bag.join(', ')}]` : '';
    const why = r.ok ? '' : `\n  ${r.reason}${(r.errors || []).length ? '\n  ' + r.errors.join('\n  ') : ''}`;
    return head + stages.join('') + end + why;
}

// The scripts the golden covers: the fighter (ruling Q1-2) and the sneak
// (ruling Q1-8), on the golden's seed, and the everyday loops (ruling AL1R1)
// on a seed of their own, which --script=loops also uses unless --seed is given.
const LOOPS_SEED = 2;
const OWN_SEED = { loops: LOOPS_SEED };
// The whole game (ruling AW1R1 a, plans/aw1-whole-game-autoplay.md) runs on the
// golden's seed too. It plays about a thousand turns, so it gets a longer wait.
const OWN_TIMEOUT = { game: 900000 };
const CHECKED = [{ script: 'quest' }, { script: 'sneak' }, { script: 'loops', seed: LOOPS_SEED }, { script: 'game' }];

// What the golden keeps of a run: whether it finished, where it ended, and
// each stage's score. A loops run also keeps what it ended holding; quest
// and sneak entries have no `end`, but keep what they carried out of the Sewer.
const summary = (r) => ({
    script: r.script, seed: r.seed, finished: !!r.finished, reason: r.finished ? null : r.reason,
    fingerprint: r.fingerprint, turn: r.turn, deaths: r.deaths, stages: r.stages || [],
    ...(r.end ? { end: r.end } : {}),
    // The bag and gold at the moment the run first left the Sewer, when it did
    // (plans/ho2-sewer-haul-record.md). The loops run never enters it.
    ...(r.sewerExits?.length ? { sewerExit: { bag: r.sewerExits[0].bag, gold: r.sewerExits[0].gold } } : {}),
});

// Every leaf that differs, as "path: was -> now".
function drift(want, got, at = '') {
    if (typeof want !== 'object' || want === null || typeof got !== 'object' || got === null) {
        return JSON.stringify(want) === JSON.stringify(got) ? [] : [`${at || '(root)'}: ${JSON.stringify(want)} -> ${JSON.stringify(got)}`];
    }
    const keys = new Set([...Object.keys(want), ...Object.keys(got)]);
    return [...keys].flatMap((k) => drift(want[k], got[k], at ? `${at}.${k}` : k));
}

const o = parseArgs(process.argv.slice(2));
const GOLDEN = path.resolve(ROOT, '..', 'tools', 'autoplay-golden.json');
// The same runs as heroic spirits (plans/heroic-spirits.md): written with the
// golden, and diffed on --check so a drift says what the hero did differently.
// Evidence only: pass or fail stays the golden's.
const SPIRITS = path.resolve(ROOT, '..', 'tools', 'autoplay-spirits-golden.json');
if (o.check) o.seed = JSON.parse(readFileSync(GOLDEN, 'utf8')).seed;
if (!o.seedGiven && OWN_SEED[o.script] != null) o.seed = OWN_SEED[o.script];
const scored = o.check || o.write;
const timeoutGiven = process.argv.some((a) => a.startsWith('--timeout'));
const waitFor = (script) => (timeoutGiven ? o.timeout : OWN_TIMEOUT[script] ?? o.timeout);
if (!scored) o.timeout = waitFor(o.script);
const jobs = scored ? CHECKED.map(({ script, seed }) => ({ ...o, script, seed: seed ?? o.seed, timeout: waitFor(script) }))
    : Array.from({ length: o.repeat }, () => o);
const server = await serve();
const base = `http://127.0.0.1:${server.address().port}`;
const chrome = await launchChrome();
if (!chrome) {
    console.error('autoplay: no Chrome found — set CHROME_PATH');
    server.close();
    process.exit(3);
}

let code = 0;
try {
    const cdp = await connect(chrome.port);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: SEWER_WATCH });
    const consoleErrors = [];
    cdp.on((m) => {
        if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
            consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
        }
    });
    const runs = [];
    for (const [i, job] of jobs.entries()) {
        consoleErrors.length = 0;
        const r = await runOnce(cdp, base, job);
        if (consoleErrors.length) { r.ok = false; r.reason = r.reason || 'console errors'; r.errors = [...(r.errors || []), ...consoleErrors]; }
        runs.push(r);
        if (!o.json) console.log(line(i, r));
    }
    const prints = new Set(runs.map((r) => r.fingerprint));
    const disagree = !scored && runs.length > 1 && prints.size > 1;
    if (o.json) console.log(JSON.stringify({ options: o, runs, deterministic: !disagree }, null, 2));
    else if (!scored && runs.length > 1) {
        console.log(disagree
            ? `NONDETERMINISTIC: ${prints.size} different end states from seed ${o.seed}`
            : `deterministic: ${runs.length} runs, one end state (${[...prints][0]})`);
    }
    // Whether a run finishes is part of what the golden records (ruling Q1-8
    // made the fighter's failure the expected outcome), so a run that does not
    // finish is reported, and fails the check only if that is a change.
    const golden = { seed: o.seed, runs: Object.fromEntries(runs.map((r) => [r.script, summary(r)])) };
    const spirits = { seed: o.seed, runs: Object.fromEntries(runs.map((r) => [r.script, r.spirit ?? null])) };
    if (o.write) {
        writeFileSync(GOLDEN, JSON.stringify(golden, null, 2) + '\n');
        console.log(`wrote ${path.relative(process.cwd(), GOLDEN)}`);
        writeFileSync(SPIRITS, JSON.stringify(spirits) + '\n');
        console.log(`wrote ${path.relative(process.cwd(), SPIRITS)}`);
    }
    let checkFailed = false;
    if (o.check) {
        const diffs = drift(JSON.parse(readFileSync(GOLDEN, 'utf8')), golden);
        if (diffs.length) { console.log('DRIFT from the autoplay golden:'); for (const d of diffs) console.log(`  ${d}`); }
        else console.log('autoplay golden matches — no drift');
        for (const r of runs) if (!r.finished) console.log(`not finished (${r.script}): ${r.reason}`);
        if (!existsSync(SPIRITS)) console.log('no golden spirits yet — autoplay:write records them');
        else {
            const want = JSON.parse(readFileSync(SPIRITS, 'utf8')).runs || {};
            const told = runs.map((r) => ({ r, d: diffSpirits(want[r.script] ?? null, r.spirit ?? null) }));
            if (told.every(({ d }) => d.same)) console.log('spirits match');
            else {
                if (!diffs.length) console.log('SPIRITS DIFFER while the golden matches (evidence only):');
                for (const { r, d } of told) {
                    const who = r.spirit?.hero || want[r.script]?.hero || r.script;
                    console.log(`spirit ${who} (${r.script}, seed ${r.seed}):`);
                    for (const l of describeDiff(d)) console.log(`  ${l}`);
                }
            }
        }
        checkFailed = diffs.length > 0;
    }
    const failed = runs.some((r) => !r.ok && !(scored && r.finished === false && !(r.errors || []).length));
    code = failed || checkFailed ? 1 : disagree ? 2 : 0;
    cdp.close();
} finally {
    killTree(chrome.proc);
    server.close();
    await rm(chrome.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}
process.exit(code);
