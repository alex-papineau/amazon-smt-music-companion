const assert = require('assert');
const fs = require('fs');

// config.js is a plain browser script with no exports, so run it and grab what we need.
const code = fs.readFileSync('config.js', 'utf8');
const { CONFIG, getShuffledTrackUrls, getNextTrackUrl, getTrackUrl } = new Function(code + '; return { CONFIG, getShuffledTrackUrls, getNextTrackUrl, getTrackUrl };')();


// A shuffle has every track in it, once.
const deck = getShuffledTrackUrls();
assert.strictEqual(deck.length, CONFIG.TRACKS.length, "Deck must contain all tracks");
assert.strictEqual(new Set(deck).size, CONFIG.TRACKS.length, "Deck must not contain duplicates");

// Nothing repeats until every track has played.
const queue = [...deck];
const played = [];
while (queue.length > 0) {
    const { nextTrack, remainingQueue } = getNextTrackUrl(played[played.length - 1], queue);
    played.push(nextTrack);
    queue.length = 0;
    queue.push(...remainingQueue);
}
assert.strictEqual(played.length, CONFIG.TRACKS.length, "Must play all tracks from queue");
assert.strictEqual(new Set(played).size, CONFIG.TRACKS.length, "No duplicates while queue not exhausted");

// When the queue is empty we get a new one, and it doesn't start with the track that just played.
const replenished = getNextTrackUrl(played[played.length - 1], []);
assert.ok(replenished.nextTrack, "Should return next track when queue was empty");
assert.strictEqual(replenished.remainingQueue.length, CONFIG.TRACKS.length - 2, "Remaining queue should have tracks - 2 (1 excluded current, 1 popped next)");
assert.notStrictEqual(replenished.nextTrack, played[played.length - 1], "Should not repeat current track when replenished");


console.log("All shuffle tests passed!");
