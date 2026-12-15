import designReviewContent from './design-review-content.cjs';

export function designReviews(saved, { hashes } = designReviewContent()) {
  const items = {};
  for (const [id, entry] of Object.entries(saved?.items ?? {})) {
    if (!hashes.has(id)) continue;
    const { hash, status, note, updatedAt } = entry;
    const changed = hashes.get(id) !== hash;
    // Never silently re-enable an excluded item after editing its content.
    items[id] = { status: changed && status === 'approved' ? 'pending' : status,
      note, updatedAt, ...(changed && { changed }) };
  }
  return { revision: saved?.revision ?? 0, mode: saved?.mode ?? 'prefer', items };
}

// Only IDs and approved content hashes travel with a run. In particular, a
// private review note must not reach project files, events or model prompts.
export function designSelection(saved) {
  if (!saved) return undefined;
  const approved = {};
  const excluded = [];
  for (const [id, entry] of Object.entries(saved.items)) {
    if (entry.status === 'approved') approved[id] = entry.hash;
    if (entry.status === 'excluded') excluded.push(id);
  }
  return { revision: saved.revision, mode: saved.mode, approved, excluded };
}

export function designPriorities(selection) {
  if (!selection) return () => 0;
  const excluded = new Set(selection.excluded);
  const approved = Object.entries(selection.approved);
  const hashes = approved.length ? designReviewContent().hashes : null;
  const current = new Set(approved.filter(([id, hash]) => hashes.get(id) === hash).map(([id]) => id));
  return id => excluded.has(id) ? -1 : current.has(id) ? 1 : selection.mode === 'only' ? -1 : 0;
}

export function designReviewActions(store, WorkflowError) {
  function validateCatalog(catalog) {
    const content = designReviewContent();
    if (catalog !== undefined && catalog !== content.version) {
      throw new WorkflowError(409, '素材内容已更新，请刷新页面后重新核对。');
    }
    return content;
  }
  return {
    async design_reviews({ catalog } = {}) {
      const content = validateCatalog(catalog);
      return designReviews((await store.read({ compact: true, activeOnly: true })).designReviews, content);
    },
    async review_design({ catalog, expectedRevision, ...change }) {
      const content = validateCatalog(catalog);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new WorkflowError(400, '缺少有效的筛选版本。');
      const { id, status, note, mode } = change;
      const editingMode = Object.hasOwn(change, 'mode');
      const fields = Object.keys(change).length;
      if (editingMode) {
        if (fields !== 1 || !['prefer', 'only'].includes(mode)) throw new WorkflowError(400, '推荐设置无效。');
      } else if (fields !== 3 || !content.hashes.has(id) || !['approved', 'excluded', 'pending'].includes(status)
        || typeof note !== 'string' || note.length > 240 || note.includes('\0')) {
        throw new WorkflowError(400, '请核对素材、筛选结果和不超过 240 字的备注。');
      }
      return store.transact(state => {
        const reviews = state.designReviews ??= { revision: 0, mode: 'prefer', items: {} };
        if (reviews.revision !== expectedRevision) throw new WorkflowError(409, '其他操作已更新筛选结果，请重新读取后再保存。');
        if (editingMode) reviews.mode = mode;
        else if (status === 'pending' && !note.trim()) delete reviews.items[id];
        else reviews.items[id] = { status, note: note.trim(), updatedAt: new Date().toISOString(), hash: content.hashes.get(id) };
        reviews.revision++;
        return designReviews(reviews, content);
      });
    },
  };
}
