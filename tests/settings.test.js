const test = require('node:test');
const assert = require('node:assert');
const schema = require('../settings-schema.js');

const palette = {
  void: '#100709', accent: '#BB33DB', accent2: '#4F24DF', text: '#FFFFFF',
  sub: '#A86394', chip: '#F2A6FF', peak: '#F2A6FF', dim: '#701090',
  ramp: ['#3029E0', '#4F24DF', '#BB33DB', '#F2A6FF', '#FFFFFF'],
};

test('cleanPatch keeps valid new settings', () => {
  const p = schema.cleanPatch({ scale: 1.2, opacity: 0.5, pixel: -1, fps: 0, sensitivity: 2, kick: 0, smoothing: 1, barWidth: 'wide', alwaysOnTop: false });
  assert.deepEqual(p, { scale: 1.2, opacity: 0.5, pixel: -1, fps: 0, sensitivity: 2, kick: 0, smoothing: 1, barWidth: 'wide', alwaysOnTop: false });
});

test('cleanPatch drops out-of-range, wrong-type and unknown values', () => {
  const p = schema.cleanPatch({ scale: 5, opacity: '0.5', fps: 45, barWidth: 'huge', theme: 'nope', pixel: NaN, musicRoot: 'C:\\', positions: {}, evil: 1 });
  assert.deepEqual(p, {});
});

test('custom theme must be a full palette of hex colors', () => {
  assert.deepEqual(schema.cleanPatch({ customTheme: palette }).customTheme, palette);
  assert.deepEqual(schema.cleanPatch({ customTheme: null }), { customTheme: null });
  assert.deepEqual(schema.cleanPatch({ customTheme: { ...palette, accent: 'red' } }), {});
  assert.deepEqual(schema.cleanPatch({ customTheme: { ...palette, ramp: palette.ramp.slice(0, 4) } }), {});
  assert.deepEqual(schema.cleanPatch({ customTheme: { ...palette, accent: 'url(x)' } }), {});
  // extra keys such as a hand-written "panel" are not carried over
  assert.ok(!('panel' in schema.cleanPatch({ customTheme: { ...palette, panel: 'rgba(0,0,0,.5)' } }).customTheme));
});

test('normalize fills defaults for an old settings file and keeps positions', () => {
  const s = schema.normalize({ mode: 'ring', layout: 'orb', volume: 0.5, positions: { orb: { x: 1, y: 2 }, bad: { x: 0, y: 0 }, pill: { x: 'a' } } });
  assert.equal(s.mode, 'ring');
  assert.equal(s.scale, 1);
  assert.equal(s.opacity, 0.8);
  assert.equal(s.fps, 60);
  assert.equal(s.barWidth, 'normal');
  assert.deepEqual(s.positions, { orb: { x: 1, y: 2 } });
});

test('normalize falls back from the custom theme when there is no palette', () => {
  assert.equal(schema.normalize({ theme: 'custom' }).theme, 'wallpaper');
  assert.equal(schema.normalize({ theme: 'custom', customTheme: palette }).theme, 'custom');
  assert.equal(schema.normalize(null).theme, 'wallpaper');
});
