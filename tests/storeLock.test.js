import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withLock } from '../src/store/storeLock.js';
import { tmpDir } from '../src/utils/fsUtils.js';

test('withLock: serializes concurrent callers so only one runs at a time', async () => {
  const locksDir = await tmpDir('hpm-test-locks-');
  let running = 0;
  let maxConcurrent = 0;
  const order = [];

  async function task(id) {
    return withLock(locksDir, 'shared-resource', async () => {
      running++;
      maxConcurrent = Math.max(maxConcurrent, running);
      order.push(`start-${id}`);
      await new Promise((r) => setTimeout(r, 30));
      order.push(`end-${id}`);
      running--;
      return id;
    });
  }

  const results = await Promise.all([task(1), task(2), task(3)]);
  assert.deepEqual(results.sort(), [1, 2, 3]);
  assert.equal(maxConcurrent, 1, 'no two callers should hold the lock simultaneously');

  // Every start must be immediately followed by its own end before the
  // next start (strict serialization).
  for (let i = 0; i < order.length; i += 2) {
    const id = order[i].split('-')[1];
    assert.equal(order[i + 1], `end-${id}`);
  }
});

test('withLock: releases the lock even if the callback throws', async () => {
  const locksDir = await tmpDir('hpm-test-locks-');
  await assert.rejects(() => withLock(locksDir, 'r', async () => {
    throw new Error('boom');
  }));
  // Lock must be free again -> this should resolve promptly, not hang.
  const result = await withLock(locksDir, 'r', async () => 'ok');
  assert.equal(result, 'ok');
});

test('withLock: different lock names do not block each other', async () => {
  const locksDir = await tmpDir('hpm-test-locks-');
  const events = [];

  async function timedTask(name, ms) {
    return withLock(locksDir, name, async () => {
      events.push({ name, phase: 'start', t: Date.now() });
      await new Promise((r) => setTimeout(r, ms));
      events.push({ name, phase: 'end', t: Date.now() });
    });
  }

  await Promise.all([timedTask('lock-a', 60), timedTask('lock-b', 60)]);

  // Structural assertion instead of a raw wall-clock budget (which is
  // flaky under CPU-contended CI/sandboxed environments): independent
  // locks must OVERLAP in time — lock-b's start must occur before
  // lock-a's end (and vice versa is fine too, order between a/b isn't
  // guaranteed, only that they don't serialize).
  const startA = events.find((e) => e.name === 'lock-a' && e.phase === 'start').t;
  const endA = events.find((e) => e.name === 'lock-a' && e.phase === 'end').t;
  const startB = events.find((e) => e.name === 'lock-b' && e.phase === 'start').t;
  const endB = events.find((e) => e.name === 'lock-b' && e.phase === 'end').t;

  const overlap = startB < endA && startA < endB;
  assert.ok(
    overlap,
    `expected independent locks to run concurrently (overlap), got a:[${startA},${endA}] b:[${startB},${endB}]`
  );
});
