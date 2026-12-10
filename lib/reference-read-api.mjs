import { cardById, openReferences, searchCards, websiteCount } from './reference-store.mjs';
import { ControlError } from './control.mjs';

export function readReference(action, params) {
  const db = openReferences();
  try {
    if (action === 'search_references') {
      const { query, provider, story = false } = params;
      if (
        typeof query !== 'string' ||
        query.length > 600 ||
        typeof story !== 'boolean' ||
        !['', 'awesome', 'designtaste', 'sqrap'].includes(provider)
      )
        throw new ControlError(400, '无效的参考库查询。');
      const total = db ? websiteCount(db) : 0;
      return {
        indexed: total > 0,
        total,
        rows: total ? searchCards(db, query, { provider, story, limit: 30 }) : [],
      };
    }
    if (
      typeof params.id !== 'string' ||
      typeof params.view !== 'string' ||
      !/^[a-f0-9]{64}$/.test(params.revision)
    )
      throw new ControlError(400, '无效的参考图查询。');
    const card = db && cardById(db, params.id, params.revision);
    if (!card || !Object.hasOwn(card.checksums, params.view))
      throw new ControlError(404, '找不到这张归档截图。');
    const blob = db.prepare('SELECT data FROM media WHERE hash=?').get(card.checksums[params.view]);
    if (!blob) throw new ControlError(404, '找不到归档文件。');
    return {
      content: Buffer.from(blob.data).toString('base64'),
      mime: new URL(card.images[params.view]).pathname.endsWith('.webp') ? 'image/webp' : 'image/jpeg',
    };
  } finally {
    db?.close();
  }
}
