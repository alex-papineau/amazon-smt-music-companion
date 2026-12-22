// Plays the music and decides when it should start or stop.

let audioPlayer = new Audio();
audioPlayer.loop = false;
audioPlayer.crossOrigin = 'anonymous';

let currentTrackUrl = '';
let shuffleQueue = [];
let isBrowserFocused = true;
let isPopupOpen = false;
let isSyncing = false;
let pendingSync = false;

const MAX_LOAD_ERRORS = 3;
let loadErrors = 0;

// Look up the readable name for a track. Accepts a full URL or just the filename.
function getTrackDisplayName(urlOrFilename) {
    if (!urlOrFilename) return "Unknown Track";
    const filename = urlOrFilename.split('/').pop();
    const trackObj = CONFIG.TRACKS.find(t => t.filename === filename || getTrackUrl(t.filename) === urlOrFilename);
    return trackObj ? trackObj.name : "Unknown Track";
}

// Set up the shuffle queue and fill in any settings that are missing.
async function initSession() {
    try {
        const session = await chrome.storage.session.get(['sessionInitialized', 'shuffleQueue']);
        const local = await chrome.storage.local.get(['enabled', 'volume', 'track', 'repeat']);

        if (!session.sessionInitialized) {
            // The browser was just opened. Shuffle everything, but pick up the last track if there was one.
            shuffleQueue = getShuffledTrackUrls();
            const initialTrack = local.track || shuffleQueue.shift();

            await chrome.storage.session.set({
                sessionInitialized: true,
                shuffleQueue
            });

            await chrome.storage.local.set({
                enabled: local.enabled ?? true,
                volume: local.volume ?? 50,
                track: initialTrack,
                repeat: local.repeat ?? false
            });
        } else {
            // Firefox unloaded this script and started it again, so carry on with the same queue.
            shuffleQueue = session.shuffleQueue || getShuffledTrackUrls();
            if (!local.track) {
                const nextTrack = shuffleQueue.shift() || getDefaultTrackUrl();
                await chrome.storage.local.set({ track: nextTrack });
            }
        }
    } catch (e) {
        console.error("Session init error:", e);
    }
}

// Is the user looking at Amazon in the window they used last?
async function isAmazonActiveInFocusedWindow() {
    try {
        const lastWin = await chrome.windows.getLastFocused({ populate: true, windowTypes: ['normal'] });
        if (lastWin && lastWin.tabs) {
            const activeTab = lastWin.tabs.find(t => t.active);
            if (activeTab && activeTab.url) {
                return isAmazonUrl(activeTab.url);
            }
        }
    } catch (e) {
        console.error("Window check error:", e);
    }
    return false;
}

// Tell the open Amazon tab which track is on, so it can show "Now Playing".
async function notifyActiveAmazonTabOfTrack(trackName) {
    try {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (tab && tab.id && tab.url && isAmazonUrl(tab.url)) {
            chrome.tabs.sendMessage(tab.id, { type: 'TRACK_CHANGED', trackName }).catch(() => {});
        }
    } catch (e) {}
}

// Move on to the next track in the queue.
async function advanceToNextTrack() {
    const { nextTrack, remainingQueue } = getNextTrackUrl(currentTrackUrl, shuffleQueue);
    shuffleQueue = remainingQueue;

    chrome.storage.session.set({ shuffleQueue }).catch(() => {});

    await chrome.storage.local.set({ track: nextTrack });
}

// Make the player match the saved settings and the current tab.
// Only one run at a time. If something changes halfway through, it runs again at the end.
async function syncPlaybackState() {
    if (isSyncing) {
        pendingSync = true;
        return;
    }
    isSyncing = true;

    try {
        const { enabled, volume, track, repeat } = await chrome.storage.local.get(['enabled', 'volume', 'track', 'repeat']);
        const isAmazon = await isAmazonActiveInFocusedWindow();

        // Only play if the user has it switched on, is in the browser, and is on Amazon.
        // Opening our popup still counts as being in the browser.
        const shouldPlay = (enabled !== false) && (isBrowserFocused || isPopupOpen) && isAmazon;

        if (volume !== undefined) {
            audioPlayer.volume = Math.max(0, Math.min(1, volume / 100));
        }

        audioPlayer.loop = !!repeat;

        // Setting src restarts the track, so leave it alone unless the track really changed.
        const trackUrl = getTrackUrl(track);
        if (trackUrl && trackUrl !== currentTrackUrl) {
            console.log(`Loading track: ${trackUrl}`);
            currentTrackUrl = trackUrl;
            audioPlayer.src = trackUrl;
        }

        if (shouldPlay) {
            if (audioPlayer.paused && currentTrackUrl) {
                console.log('Starting playback');
                // Don't await this. On a slow connection play() can hang, and then we couldn't
                // pause or change tracks until it finished.
                audioPlayer.play().catch(err => {
                    if (err.name !== 'AbortError') {
                        console.error('Playback start error:', err);
                    }
                });
            }
        } else {
            if (!audioPlayer.paused) {
                console.log('Pausing playback');
                audioPlayer.pause();
            }
        }

        console.log(`State synced: shouldPlay=${shouldPlay}, isAmazon=${isAmazon}, focused=${isBrowserFocused}, popupOpen=${isPopupOpen}, track=${currentTrackUrl}`);
    } catch (err) {
        console.error("Error during syncPlaybackState:", err);
    } finally {
        isSyncing = false;
        if (pendingSync) {
            pendingSync = false;
            syncPlaybackState();
        }
    }
}

// When a track finishes, play the next one unless repeat is on.
audioPlayer.onended = async () => {
    const { repeat } = await chrome.storage.local.get('repeat');
    if (!repeat) {
        console.log('Track ended, advancing to next track in shuffle queue...');
        await advanceToNextTrack();
    }
};

audioPlayer.onplaying = () => {
    loadErrors = 0;
};

// If a track won't load, try the next one. If several fail in a row we're probably offline,
// so give up for now. Clearing currentTrackUrl means we try again the next time the user
// switches tabs, loads a page or changes a setting.
audioPlayer.onerror = async () => {
    console.error('Track failed to load:', currentTrackUrl);
    loadErrors++;
    if (loadErrors > MAX_LOAD_ERRORS) {
        loadErrors = 0;
        currentTrackUrl = '';
        return;
    }
    await advanceToNextTrack();
};

// Messages from the popup and from Amazon pages.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'AMAZON_VISITED') {
        chrome.storage.local.get(['track']).then(({ track }) => {
            sendResponse({ trackName: getTrackDisplayName(track || currentTrackUrl) });
        });
        syncPlaybackState();
        return true;
    } else if (message.type === 'RANDOMIZE_TRACK') {
        advanceToNextTrack();
    } else if (message.type === 'RESTART_TRACK') {
        if (audioPlayer) {
            audioPlayer.currentTime = 0;
            syncPlaybackState();
        }
    } else if (message.type === 'GET_PROGRESS') {
        isAmazonActiveInFocusedWindow().then(isAmazon => {
            if (audioPlayer && !isNaN(audioPlayer.duration)) {
                sendResponse({
                    currentTime: audioPlayer.currentTime,
                    duration: audioPlayer.duration,
                    paused: audioPlayer.paused,
                    isAmazon
                });
            } else {
                sendResponse({ currentTime: 0, duration: 0, paused: true, isAmazon });
            }
        });
        return true;
    } else if (message.type === 'SEEK_TRACK') {
        if (audioPlayer && audioPlayer.duration) {
            audioPlayer.currentTime = (message.progress / 100) * audioPlayer.duration;
            sendResponse({ success: true });
        }
        return false;
    } else if (message.type === 'FORCE_PLAY') {
        chrome.storage.local.set({ enabled: true });
        return false;
    } else if (message.type === 'FORCE_PAUSE') {
        chrome.storage.local.set({ enabled: false });
        return false;
    } else if (message.type === 'USER_INTERACTED') {
        if (audioPlayer && audioPlayer.paused) {
            syncPlaybackState();
        }
        return false;
    }
    return false;
});

// The popup holds a connection open, which is how we know when it closes.
// Amazon pages connect too, to stop Firefox from unloading this script.
chrome.runtime.onConnect.addListener((port) => {
    if (port.name === 'popup') {
        isPopupOpen = true;
        port.onDisconnect.addListener(() => {
            isPopupOpen = false;
            syncPlaybackState();
        });
    } else if (port.name === 'keep-alive') {
        port.onMessage.addListener(() => { /* Nothing to do. Getting the message is enough. */ });
    }
});

// The popup saves settings to storage, and we pick up the changes here.
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') {
        if (changes.track && changes.track.newValue) {
            notifyActiveAmazonTabOfTrack(getTrackDisplayName(changes.track.newValue));
        }
        syncPlaybackState();
    }
});

// Wake up every 30 seconds so Firefox doesn't unload this script mid-song.
chrome.alarms.create('heartbeat', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => { /* Nothing to do. Waking up is the point. */ });

// Check again whenever the user changes window, tab or page.
chrome.windows.onFocusChanged.addListener((windowId) => {
    // Remember this even while the popup is open, or we'd miss the user switching to another app.
    isBrowserFocused = (windowId !== chrome.windows.WINDOW_ID_NONE);
    syncPlaybackState();
});

chrome.tabs.onActivated.addListener(() => {
    syncPlaybackState();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url || changeInfo.status === 'complete') {
        setTimeout(syncPlaybackState, 50);
    }
});

chrome.tabs.onRemoved.addListener(() => {
    setTimeout(syncPlaybackState, 50);
});

// Get everything going when the script loads.
(async () => {
    await initSession();
    try {
        const win = await chrome.windows.getLastFocused({ populate: false });
        if (win && win.focused !== undefined) {
            isBrowserFocused = win.focused;
        }
    } catch (e) {}
    syncPlaybackState();
})();
