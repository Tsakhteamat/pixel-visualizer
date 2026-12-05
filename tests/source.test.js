const test = require('node:test');
const assert = require('node:assert');
const { pickSource, mediaTime } = require('../renderer/source.js');

const spotify = (playing) => ({ app: 'SPOTIFY', playing, position: 10, duration: 200, updatedAt: 1000 });

test('whatever plays is shown', () => {
  assert.equal(pickSource({ playerTrack: true, playerPlaying: true, media: spotify(true), last: 'external' }).shown, 'player');
  assert.equal(pickSource({ playerTrack: true, playerPlaying: false, media: spotify(true), last: 'player' }).shown, 'external');
});

test('when nothing plays, the last one that played stays', () => {
  assert.equal(pickSource({ playerTrack: true, playerPlaying: false, media: spotify(false), last: 'external' }).shown, 'external');
  assert.equal(pickSource({ playerTrack: true, playerPlaying: false, media: spotify(false), last: 'player' }).shown, 'player');
});

test('falls back to what exists, then to system audio', () => {
  assert.equal(pickSource({ playerTrack: false, playerPlaying: false, media: spotify(false), last: 'player' }).shown, 'external');
  assert.equal(pickSource({ playerTrack: true, playerPlaying: false, media: null, last: 'external' }).shown, 'player');
  assert.equal(pickSource({ playerTrack: false, playerPlaying: false, media: null, last: 'external' }).shown, 'system');
});

test('remembers who played last', () => {
  assert.equal(pickSource({ playerTrack: true, playerPlaying: true, media: null, last: 'external' }).last, 'player');
  assert.equal(pickSource({ playerTrack: true, playerPlaying: false, media: spotify(true), last: 'player' }).last, 'external');
  assert.equal(pickSource({ playerTrack: true, playerPlaying: false, media: null, last: 'external' }).last, 'external');
});

test('media position moves on only while playing, within the track', () => {
  assert.equal(mediaTime(spotify(true), 6000), 15);
  assert.equal(mediaTime(spotify(false), 6000), 10);
  assert.equal(mediaTime(spotify(true), 1_000_000), 200);
  assert.equal(mediaTime({ playing: true, position: 3, duration: 0, updatedAt: 0 }, 9999), 3);
  assert.equal(mediaTime(null, 1), 0);
});
