// Stay connected while the popup is open, so the background script knows not to pause.
const popupPort = chrome.runtime.connect({ name: 'popup' });

const volumeSlider = document.getElementById('volume-slider');
const trackSelect = document.getElementById('track-select');
const toggleBtn = document.getElementById('toggle-btn');
const restartBtn = document.getElementById('restart-btn');
const randomBtn = document.getElementById('random-btn');
const repeatBtn = document.getElementById('repeat-btn');
const marketStatus = document.getElementById('market-status');
const progressBar = document.getElementById('progress-bar');
const timeDisplay = document.getElementById('time-display');

let isCurrentlyOnAmazon = false;
let isSeeking = false;

// Fill the dropdown with every track.
function populateTracks() {
    trackSelect.innerHTML = '';
    CONFIG.TRACKS.forEach(track => {
        const option = document.createElement('option');
        option.value = getTrackUrl(track.filename);
        option.textContent = track.name;
        trackSelect.appendChild(option);
    });
}

// Show the saved settings when the popup opens.
chrome.storage.local.get(['enabled', 'volume', 'track', 'repeat'], (data) => {
    populateTracks();

    const isEnabled = data.enabled !== false;
    updateToggleIcon(isEnabled, true);

    volumeSlider.value = data.volume ?? 50;
    trackSelect.value = data.track || getDefaultTrackUrl();

    updateRepeatState(!!data.repeat);
    checkAmazonTab();
});

function updateRepeatState(isRepeating) {
    if (isRepeating) {
        repeatBtn.classList.add('active');
    } else {
        repeatBtn.classList.remove('active');
    }
}

function updateMarketStatus(isAmazon) {
    isCurrentlyOnAmazon = !!isAmazon;
    if (isCurrentlyOnAmazon) {
        marketStatus.textContent = "ONLINE";
        marketStatus.style.color = "#fff";
        marketStatus.style.opacity = "1";
    } else {
        marketStatus.textContent = "OFFLINE // NO TARGET DETECTED";
        marketStatus.style.color = "var(--accent-red)";
        marketStatus.style.opacity = "0.8";
    }
}

async function checkAmazonTab() {
    try {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        updateMarketStatus(isAmazonUrl(tab?.url));
    } catch (e) {
        console.error("Popup checkAmazonTab failed", e);
    }
}

function formatTime(seconds) {
    if (isNaN(seconds)) return "0:00";
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function updateProgress() {
    chrome.runtime.sendMessage({ type: 'GET_PROGRESS' }, (response) => {
        if (chrome.runtime.lastError) return;
        if (response) {
            const { currentTime, duration, paused, isAmazon } = response;
            if (isAmazon !== undefined) {
                updateMarketStatus(isAmazon);
            }
            if (duration > 0) {
                if (!isSeeking) progressBar.value = (currentTime / duration) * 100;
                timeDisplay.textContent = `${formatTime(currentTime)} / ${formatTime(duration)}`;
            }
            chrome.storage.local.get('enabled', (data) => {
                updateToggleIcon(data.enabled !== false, paused);
            });
        }
    });
}

// Keep the time and seek bar up to date. This stops by itself when the popup closes.
const progressInterval = setInterval(updateProgress, 400);

// Don't move the slider while the user is dragging it. Jump to the new spot when they let go.
progressBar.addEventListener('input', () => {
    isSeeking = true;
});

progressBar.addEventListener('change', () => {
    isSeeking = false;
    chrome.runtime.sendMessage({ type: 'SEEK_TRACK', progress: parseFloat(progressBar.value) });
});

// If they let go right where they started, 'change' never fires, so catch that here.
document.addEventListener('pointerup', () => {
    isSeeking = false;
});

function updateToggleIcon(enabled, actualPaused) {
    // popup.css swaps the play and pause icons based on this class. The button shows what a
    // click will do. The logo at the top shows whether music is playing right now.
    if (enabled) {
        toggleBtn.classList.add('active-power');
    } else {
        toggleBtn.classList.remove('active-power');
    }

    const statusIcon = document.getElementById('status-icon');
    if (statusIcon) {
        statusIcon.style.opacity = (enabled && !actualPaused) ? "1" : "0.5";
        statusIcon.style.filter = (enabled && !actualPaused) ? "none" : "grayscale(1)";
    }
}

volumeSlider.addEventListener('input', () => {
    chrome.storage.local.set({ volume: parseInt(volumeSlider.value) });
});

trackSelect.addEventListener('change', () => {
    chrome.storage.local.set({ track: trackSelect.value, enabled: true });
});

toggleBtn.addEventListener('click', async () => {
    const data = await chrome.storage.local.get('enabled');
    const currentlyEnabled = data.enabled !== false;
    chrome.storage.local.set({ enabled: !currentlyEnabled });
});

restartBtn.addEventListener('click', () => {
    chrome.storage.local.set({ enabled: true });
    chrome.runtime.sendMessage({ type: 'RESTART_TRACK' });

    restartBtn.style.backgroundColor = "#fff";
    setTimeout(() => restartBtn.style.backgroundColor = "", 150);
});

randomBtn.addEventListener('click', () => {
    chrome.storage.local.set({ enabled: true });
    chrome.runtime.sendMessage({ type: 'RANDOMIZE_TRACK' });

    randomBtn.style.backgroundColor = "#fff";
    setTimeout(() => randomBtn.style.backgroundColor = "", 150);
});

repeatBtn.addEventListener('click', () => {
    const newState = !repeatBtn.classList.contains('active');
    updateRepeatState(newState);
    chrome.storage.local.set({ repeat: newState });
});

// The track can change while the popup is open, for example when a song ends.
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') {
        if (changes.track) {
            trackSelect.value = changes.track.newValue;
        }
        if (changes.repeat) {
            updateRepeatState(changes.repeat.newValue);
        }
    }
});
