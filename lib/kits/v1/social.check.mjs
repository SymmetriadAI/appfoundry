import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canViewPost, visibleFeed } from './social.mjs';

test('social checks current pair for both feed and detail, including bidirectional blocks', () => {
  const post = { authorId: 'author', status: 'published', visibility: 'followers' };
  const relation = { viewerId: 'reader', authorId: 'author', blockedByAuthor: false, blockedByViewer: false, follow: 'approved' };
  const feed = r => visibleFeed([post], 'reader', new Map([['author', r]]));
  assert.deepEqual(feed(relation), [post]);
  for (const change of [{ blockedByAuthor: true }, { blockedByViewer: true }, { follow: 'pending' }, { viewerId: 'other' }]) {
    assert.deepEqual(feed({ ...relation, ...change }), []);
    assert.equal(canViewPost(post, 'reader', { ...relation, ...change }), false);
  }
  assert.equal(canViewPost({ ...post, status: 'removed' }, 'author'), false);
});
