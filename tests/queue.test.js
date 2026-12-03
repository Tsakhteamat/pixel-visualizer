const test = require('node:test');
const assert = require('node:assert');
const { createQueue } = require('../renderer/queue.js');

const list = ['a', 'b', 'c', 'd'];
const seeded = (seed = 3) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

test('sequential play wraps with repeat all', () => {
  const q = createQueue();
  assert.equal(q.set(list, 2), 'c');
  assert.equal(q.next({ auto: true }), 'd');
  assert.equal(q.next({ auto: true }), 'a');
});

test('repeat off stops after the last track when it ends', () => {
  const q = createQueue();
  q.setRepeat('off');
  q.set(list, 3);
  assert.equal(q.next({ auto: true }), null);
});

test('repeat one replays on track end but manual next moves on', () => {
  const q = createQueue();
  q.setRepeat('one');
  q.set(list, 1);
  assert.equal(q.next({ auto: true }), 'b');
  assert.equal(q.next(), 'c');
});

test('prev wraps to the end with repeat all and stays at start with repeat off', () => {
  const q = createQueue();
  q.set(list, 0);
  assert.equal(q.prev(), 'd');
  q.setRepeat('off');
  q.set(list, 0);
  assert.equal(q.prev(), 'a');
});

test('shuffle starts from the chosen track and plays each track once per cycle', () => {
  const q = createQueue(seeded());
  q.setShuffle(true);
  const seen = [q.set(list, 2)];
  for (let i = 1; i < list.length; i++) seen.push(q.next({ auto: true }));
  assert.equal(seen[0], 'c');
  assert.deepEqual([...seen].sort(), [...list].sort());
});

test('toggling shuffle keeps the current track', () => {
  const q = createQueue(seeded());
  q.set(list, 1);
  q.setShuffle(true);
  assert.equal(q.current(), 'b');
  q.next();
  const cur = q.current();
  q.setShuffle(false);
  assert.equal(q.current(), cur);
});

test('jump selects a track by its list index', () => {
  const q = createQueue(seeded());
  q.set(list, 0);
  assert.equal(q.jump(3), 'd');
  assert.equal(q.index, 3);
  q.setShuffle(true);
  assert.equal(q.jump(1), 'b');
  assert.equal(q.index, 1);
});

test('empty list is safe', () => {
  const q = createQueue();
  assert.equal(q.set([]), null);
  assert.equal(q.next(), null);
  assert.equal(q.prev(), null);
});
