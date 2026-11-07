const test = require('node:test');
const assert = require('node:assert/strict');
const { frame } = require('../scripts/retro-loading');

test('renders startup/recovery artwork at configured dimensions with animated clouds and progress', () => {
  const first = frame(0);
  assert.equal(first.length, 640 * 480 * 3);
  assert.notDeepEqual(first, frame(0.25));
  assert.notDeepEqual(first, frame(0, true));
  assert.equal(frame(0, false, 960, 720).length, 960 * 720 * 3);
  // A complete cycle returns to the same cloud position and progress block.
  assert.deepEqual(first, frame(1));
});
