// Server-side policy. Provide the current relation row for this exact pair,
// including blocks in BOTH directions. Missing relation data fails closed.
export function canViewPost(post, viewerId, relation) {
  if (!post?.authorId || post.status !== 'published' || !viewerId) return false;
  if (post.authorId === viewerId) return true;
  if (relation?.viewerId !== viewerId || relation.authorId !== post.authorId ||
      relation.blockedByViewer !== false || relation.blockedByAuthor !== false) return false;
  return post.visibility === 'public' || (post.visibility === 'followers' && relation.follow === 'approved');
}

// Use the same predicate for detail, media and notification authorization.
// Pre-filter in the database as well for paginated queries.
export function visibleFeed(posts, viewerId, relations) {
  return posts.filter(post => canViewPost(post, viewerId, relations.get(post.authorId)));
}
