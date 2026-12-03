const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const music = require('../music.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viz-music-'));
const mk = (rel, content = 'x') => {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
};
mk('Artist/Album/02 Second.mp3');
mk('Artist/Album/10 Tenth.flac');
mk('Artist/Album/1 First.mp3');
mk('Artist/Album/cover.jpg');
mk('Artist/Запах Крови.mp3');
mk('FL/sample.wav');
mk('loose.ogg');
mk('.stfolder/hidden.mp3');
mk('Artist/.cache/hidden.mp3');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('isInside accepts the root and its children only', () => {
  assert.ok(music.isInside(root, root));
  assert.ok(music.isInside(root, path.join(root, 'Artist', 'Album')));
  assert.ok(!music.isInside(root, path.join(root, '..')));
  assert.ok(!music.isInside(root, path.join(root, 'Artist', '..', '..', 'etc')));
  assert.ok(!music.isInside(root, path.resolve(root, '..', path.basename(root) + '-evil')));
  assert.ok(!music.isInside(root, 'C:\\Windows'));
  assert.ok(!music.isInside(null, root));
  assert.ok(!music.isInside(root, 42));
});

test('list shows subfolders with track counts and only audio files, wav excluded', async () => {
  const r = await music.list(root, root);
  assert.deepEqual(r.dirs.map(d => [d.name, d.count]), [['Artist', 4], ['FL', 0]]);
  assert.deepEqual(r.files.map(f => f.name), ['loose.ogg']);
  assert.match(r.files[0].url, /^file:\/\//);
});

test('collect walks recursively in natural order', async () => {
  const names = (await music.collect(path.join(root, 'Artist'))).map(t => path.relative(root, t.path).replace(/\\/g, '/'));
  assert.deepEqual(names, ['Artist/Album/1 First.mp3', 'Artist/Album/02 Second.mp3', 'Artist/Album/10 Tenth.flac', 'Artist/Запах Крови.mp3']);
});
