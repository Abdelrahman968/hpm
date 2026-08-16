import { test } from 'node:test';
import assert from 'node:assert/strict';
import { satisfies, maxSatisfying, classifySpecifier, isValidRange } from '../src/resolver/semverEngine.js';

test('satisfies: caret ranges', () => {
  assert.equal(satisfies('5.1.3', '^5.0.0'), true);
  assert.equal(satisfies('6.0.0', '^5.0.0'), false);
});

test('satisfies: tilde ranges', () => {
  assert.equal(satisfies('5.1.9', '~5.1.0'), true);
  assert.equal(satisfies('5.2.0', '~5.1.0'), false);
});

test('satisfies: >= and *', () => {
  assert.equal(satisfies('9.9.9', '>=5.0.0'), true);
  assert.equal(satisfies('0.0.1', '*'), true);
});

test('satisfies: exact version', () => {
  assert.equal(satisfies('5.1.0', '5.1.0'), true);
  assert.equal(satisfies('5.1.1', '5.1.0'), false);
});

test('satisfies: latest is always true (dist-tag handled elsewhere)', () => {
  assert.equal(satisfies('1.0.0', 'latest'), true);
});

test('maxSatisfying picks the highest matching version', () => {
  const versions = ['4.0.0', '5.0.0', '5.1.0', '5.1.3', '6.0.0'];
  assert.equal(maxSatisfying(versions, '^5.0.0'), '5.1.3');
  assert.equal(maxSatisfying(versions, '~5.1.0'), '5.1.3');
  assert.equal(maxSatisfying(versions, '4.0.0'), '4.0.0');
});

test('classifySpecifier distinguishes specifier kinds', () => {
  assert.equal(classifySpecifier('^5.0.0'), 'range');
  assert.equal(classifySpecifier('npm:real-pkg@^1.0.0'), 'alias');
  assert.equal(classifySpecifier('workspace:*'), 'workspace');
  assert.equal(classifySpecifier('file:../local-pkg'), 'file');
  assert.equal(classifySpecifier('link:../local-pkg'), 'link');
  assert.equal(classifySpecifier('https://example.com/pkg.tgz'), 'tarball-url');
  assert.equal(classifySpecifier('git+https://github.com/foo/bar.git'), 'git');
});

test('isValidRange', () => {
  assert.equal(isValidRange('^5.0.0'), true);
  assert.equal(isValidRange('not-a-range-!!'), false);
});
