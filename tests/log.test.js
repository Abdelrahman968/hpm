import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLogLevel, isVerbose, isSilent, box, banner } from '../src/utils/log.js';

test('setLogLevel + isVerbose/isSilent track the current level', () => {
  setLogLevel('verbose');
  assert.equal(isVerbose(), true);
  assert.equal(isSilent(), false);

  setLogLevel('silent');
  assert.equal(isVerbose(), false);
  assert.equal(isSilent(), true);

  setLogLevel('info');
  assert.equal(isVerbose(), false);
  assert.equal(isSilent(), false);
});

test('box() does not throw with plain or ANSI-colored lines', () => {
  setLogLevel('info');
  assert.doesNotThrow(() => {
    box({ title: 'Test', lines: ['plain line', '\x1b[32mcolored line\x1b[0m'] });
  });
});

test('box() is silent (no throw, no crash) when log level is silent', () => {
  setLogLevel('silent');
  assert.doesNotThrow(() => {
    box({ title: 'Should not print', lines: ['x'] });
  });
  setLogLevel('info');
});

test('banner() does not throw', () => {
  setLogLevel('info');
  assert.doesNotThrow(() => banner('hpm init'));
});
