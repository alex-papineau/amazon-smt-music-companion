// Runs the real background.js and popup.js with a pretend browser around them.
// To run every test, use this from the project folder: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const TRACK_A = 'https://alex-papineau.github.io/amazon-smt-music-companion/music/smt4_shop.webm';

function fakeEvent() {
    const listeners = [];
    return {
        addListener: fn => listeners.push(fn),
        emit: (...args) => listeners.forEach(fn => fn(...args))
    };
}

function fakeStorage(initial, onChanged, area) {
    const data = { ...initial };
    return {
        data,
        async get(keys) {
            return Object.fromEntries([keys].flat().filter(k => k in data).map(k => [k, data[k]]));
        },
        async set(values) {
            const changes = {};
            for (const [k, v] of Object.entries(values)) changes[k] = { oldValue: data[k], newValue: v };
            Object.assign(data, values);
            onChanged.emit(changes, area);
        }
    };
}

async function startBackground({ local = {}, url = 'https://www.amazon.com/', play = async () => {} } = {}) {
    const audio = {
        paused: true, volume: 1, loop: false, duration: NaN, loads: [],
        get src() { return this.loads.at(-1); },
        set src(value) { this.loads.push(value); this.paused = true; },
        play() { this.paused = false; return play(); },
        pause() { this.paused = true; }
    };
    const tab = { id: 1, active: true, url };
    const onChanged = fakeEvent();
    const chrome = {
        storage: {
            onChanged,
            local: fakeStorage({ track: TRACK_A, ...local }, onChanged, 'local'),
            session: fakeStorage({}, onChanged, 'session')
        },
        runtime: { onMessage: fakeEvent(), onConnect: fakeEvent() },
        alarms: { create() {}, onAlarm: fakeEvent() },
        windows: {
            WINDOW_ID_NONE: -1,
            onFocusChanged: fakeEvent(),
            getLastFocused: async () => ({ focused: true, tabs: [tab] })
        },
        tabs: {
            onActivated: fakeEvent(), onUpdated: fakeEvent(), onRemoved: fakeEvent(),
            query: async () => [tab], sendMessage: async () => {}
        }
    };
    vm.runInNewContext(read('config.js') + read('background.js'), {
        chrome, URL, setTimeout, Audio: function () { return audio; },
        console: { log() {}, error() {} }
    });
    await settle();
    return { audio, chrome, tab, local: chrome.storage.local };
}

async function startPopup(local = {}) {
    const elements = {};
    const makeElement = () => {
        const classes = new Set();
        const events = {};
        return {
            style: {}, value: '', innerHTML: '', appendChild() {},
            classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
            addEventListener: (type, fn) => { events[type] = fn; },
            fire: type => events[type]?.()
        };
    };
    const document = Object.assign(makeElement(), {
        getElementById: id => (elements[id] ??= makeElement()),
        createElement: makeElement
    });
    const sent = [];
    const progress = { currentTime: 10, duration: 100, paused: true, isAmazon: false };
    let poll;
    const data = { track: TRACK_A, ...local };
    vm.runInNewContext(read('config.js') + read('popup/popup.js'), {
        document, URL, setTimeout, console,
        setInterval: fn => { poll = fn; },
        chrome: {
            runtime: {
                connect: () => ({}),
                sendMessage: (message, reply) => { sent.push(message); reply?.(progress); }
            },
            storage: {
                onChanged: fakeEvent(),
                local: { get: async (keys, cb) => { cb?.(data); return data; }, set: async v => Object.assign(data, v) }
            },
            tabs: { query: async () => [] }
        }
    });
    await settle();
    return { elements, document, sent, poll: () => poll() };
}

test('only real Amazon hostnames count as Amazon', () => {
    const isAmazonUrl = vm.runInNewContext(read('config.js') + ';isAmazonUrl', { URL });
    for (const url of ['https://www.amazon.com/dp/1', 'https://amazon.co.uk/', 'https://smile.amazon.de/', 'https://www.amazon.co.jp/']) {
        assert.strictEqual(isAmazonUrl(url), true, url);
    }
    for (const url of ['https://www.google.com/search?q=amazon.com', 'https://notamazon.com/', 'https://amazon.com.evil.net/', 'about:blank', '', undefined]) {
        assert.strictEqual(isAmazonUrl(url), false, String(url));
    }
});

test('music stays off on a page that only mentions Amazon', async () => {
    const { audio } = await startBackground({ url: 'https://www.google.com/search?q=amazon.com' });
    assert.strictEqual(audio.paused, true);
});

test('volume 0 is silent', async () => {
    const { audio } = await startBackground({ local: { volume: 0 } });
    assert.strictEqual(audio.volume, 0);
});

test('leaving Amazon pauses even while play() is still waiting for data', async () => {
    const { audio, chrome, tab } = await startBackground({ play: () => new Promise(() => {}) });
    assert.strictEqual(audio.paused, false);
    tab.url = 'https://example.com/';
    chrome.tabs.onActivated.emit();
    await settle();
    assert.strictEqual(audio.paused, true);
});

test('a track that fails to load is skipped', async () => {
    const { audio } = await startBackground();
    audio.onerror();
    await settle();
    assert.notStrictEqual(audio.src, TRACK_A);
    assert.strictEqual(audio.paused, false);
});

test('repeated load failures stop, then the next browser event retries', async () => {
    const { audio, chrome } = await startBackground();
    for (let i = 0; i < 10; i++) {
        const before = audio.loads.length;
        audio.onerror();
        await settle();
        if (audio.loads.length === before) break;
    }
    const loads = audio.loads.length;
    assert.ok(loads <= 4, `gave up after ${loads} loads`);
    chrome.tabs.onActivated.emit();
    await settle();
    assert.strictEqual(audio.loads.length, loads + 1);
});

test('saved track survives a browser restart', async () => {
    const { audio, local } = await startBackground();
    assert.strictEqual(local.data.track, TRACK_A);
    assert.strictEqual(audio.src, TRACK_A);
});

test('first run picks a track', async () => {
    const { audio } = await startBackground({ local: { track: undefined } });
    assert.ok(audio.src);
});

test('switching apps with the popup open pauses once the popup closes', async () => {
    const { audio, chrome } = await startBackground();
    const port = { name: 'popup', onDisconnect: fakeEvent() };
    chrome.runtime.onConnect.emit(port);
    chrome.windows.onFocusChanged.emit(-1);
    await settle();
    assert.strictEqual(audio.paused, false, 'keeps playing while popup is open');
    port.onDisconnect.emit();
    await settle();
    assert.strictEqual(audio.paused, true);
});

test('popup shows volume 0', async () => {
    const { elements } = await startPopup({ volume: 0 });
    assert.strictEqual(elements['volume-slider'].value, 0);
});

test('power button shows what a click will do, even when audio is paused off Amazon', async () => {
    const on = await startPopup({ enabled: true });
    on.poll();
    const off = await startPopup({ enabled: false });
    off.poll();
    assert.ok(on.elements['toggle-btn'].classList.contains('active-power'), 'enabled shows pause icon');
    assert.ok(!off.elements['toggle-btn'].classList.contains('active-power'), 'disabled shows play icon');
});

test('polling does not move the seek bar mid-drag, and seek is sent once on release', async () => {
    const { elements, document, sent, poll } = await startPopup();
    const bar = elements['progress-bar'];
    const seeks = () => sent.filter(m => m.type === 'SEEK_TRACK');
    bar.value = '70';
    bar.fire('input');
    poll();
    assert.strictEqual(bar.value, '70');
    assert.strictEqual(seeks().length, 0);
    document.fire('pointerup');
    bar.fire('change');
    assert.deepStrictEqual(seeks().map(m => m.progress), [70]);
    poll();
    assert.strictEqual(bar.value, 10);
});
