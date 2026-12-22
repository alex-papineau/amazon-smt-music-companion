// Let the background script know we're on Amazon. It replies with the current track,
// which we show once per tab.
chrome.runtime.sendMessage({ type: 'AMAZON_VISITED' }, (response) => {
    if (response && response.trackName) {
        const hasShownToast = sessionStorage.getItem('smt4_toast_shown');
        if (!hasShownToast) {
            showSamuraiToast(response.trackName);
            sessionStorage.setItem('smt4_toast_shown', 'true');
        }
    }
});

const userInteracted = () => {
    chrome.runtime.sendMessage({ type: 'USER_INTERACTED' });
};
document.addEventListener('click', userInteracted, { once: true });
document.addEventListener('keydown', userInteracted, { once: true });

// Firefox unloads background scripts that look idle, and that would stop the music.
// Staying connected and sending a ping every 15 seconds keeps ours running.
let port = null;

function connectKeepAlive() {
  port = chrome.runtime.connect({ name: 'keep-alive' });
  port.onDisconnect.addListener(() => {
    console.log("Keep-alive port disconnected. Attempting to reconnect...");
    setTimeout(connectKeepAlive, 5000);
  });
}

connectKeepAlive();

setInterval(() => {
  if (port) {
    try {
      port.postMessage({ type: 'ping' });
    } catch (e) {
      // The connection dropped. onDisconnect will set up a new one.
    }
  }
}, 15000);


// Show the message again whenever the track changes.
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'TRACK_CHANGED' && message.trackName) {
    showSamuraiToast(message.trackName);
  }
});

// Show "Now Playing" in the corner of the page.
function showSamuraiToast(trackName) {
  const existingToast = document.getElementById('smt4-toast');
  if (existingToast) {
    existingToast.remove();
  }

  const toast = document.createElement('div');
  toast.id = 'smt4-toast';
  const header = document.createElement('div');
  header.className = 'toast-header';
  header.textContent = 'Amazon SMT Music Companion';

  const body = document.createElement('div');
  body.className = 'toast-body';
  body.textContent = trackName ? `Now Playing: ${trackName}` : "";

  toast.appendChild(header);
  toast.appendChild(body);
  document.body.appendChild(toast);

  // Leave it up for 4 seconds, then take a second to fade out.
  setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => toast.remove(), 1000);
  }, 4000);
}

