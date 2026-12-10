import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import storyProfiles from '../docs/design-guidelines/landing-references/story-profiles.json' with { type: 'json' };

export function referenceHome() {
  return (
    process.env.APPFOUNDRY_REFERENCE_HOME ||
    join(process.env.APPFOUNDRY_HOME || join(homedir(), '.appfoundry'), 'reference-library')
  );
}
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export function siteKey(url) {
  const parsed = new URL(url);
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password)
    throw Error('Invalid website URL');
  return parsed.hostname.toLowerCase().replace(/^www\./, '') + parsed.pathname.replace(/\/+$/, '');
}
export const siteDomain = (url) => siteKey(url).split('/')[0];
const words = new Intl.Segmenter('zh', { granularity: 'word' });
const aliases = {
  开发者: 'developer',
  工作流: 'workflow',
  软件: 'saas',
  硬件: 'hardware product',
  电商: 'commerce retail',
  购物: 'commerce retail',
  旅行: 'travel',
  设计: 'design',
  工具: 'tools',
  作品集: 'portfolio',
  编辑: 'editorial',
  动效: 'motion animation',
  视频: 'video',
  排版: 'typography',
  字体: 'type typography',
  首屏: 'hero',
  转化: 'cta',
  移动端: 'mobile',
  手机: 'mobile',
  叙事: 'storytelling journey',
  产品演示: 'demonstration product',
  交付: 'handoff delivery',
  接入: 'setup action',
  证明: 'proof trust',
  案例: 'case',
  社会证明: 'testimonials logos',
  客户: 'customer',
  对比: 'comparison',
  产品: 'product',
  截图: 'screenshots',
  交互: 'interactive',
  安装: 'setup',
  部署: 'deployment',
  文档: 'documentation',
  定价: 'pricing',
  代码: 'code',
  极简: 'minimal',
  深色: 'dark',
  浅色: 'light',
  网格: 'grid',
  教育: 'education',
  金融: 'finance',
  医疗: 'health',
  人工智能: 'ai',
};
function tokenize(value, expand = false) {
  const input = String(value).normalize('NFKC').toLowerCase();
  const tokens = [...words.segment(input)].filter((x) => x.isWordLike).map((x) => x.segment);
  if (expand)
    for (const [key, synonym] of Object.entries(aliases))
      if (input.includes(key)) tokens.push(...synonym.split(' '));
  return [...new Set(tokens)];
}
export function openReferences({ home = referenceHome(), write = false } = {}) {
  const file = join(home, 'catalog.sqlite');
  if (!write && !existsSync(file)) return null;
  if (write) mkdirSync(home, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file, { readOnly: !write });
  db.exec('PRAGMA busy_timeout=5000');
  if (write)
    db.exec(`
    PRAGMA journal_mode=DELETE;
    CREATE TABLE IF NOT EXISTS entries(id TEXT PRIMARY KEY, provider TEXT NOT NULL, site TEXT NOT NULL, fingerprint TEXT NOT NULL,
      revision TEXT NOT NULL, checked INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS by_provider ON entries(provider,checked);
    CREATE TABLE IF NOT EXISTS revisions(id TEXT NOT NULL, revision TEXT NOT NULL, card TEXT NOT NULL, PRIMARY KEY(id,revision));
    CREATE TABLE IF NOT EXISTS media(hash TEXT PRIMARY KEY, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS media_refs(id TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(id,hash));
    CREATE INDEX IF NOT EXISTS by_hash ON media_refs(hash);
    CREATE VIRTUAL TABLE IF NOT EXISTS lookup USING fts5(id UNINDEXED, title, facets, evidence);
    CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  return db;
}
export function state(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM state WHERE key=?').get(key);
  return row ? JSON.parse(row.value) : fallback;
}
export function setState(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO state(key,value) VALUES(?,?)').run(key, JSON.stringify(value));
}
export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
export function saveCard(db, card, fingerprint, blobs) {
  const revision = digest(JSON.stringify(card));
  const prior = db.prepare('SELECT revision FROM entries WHERE id=?').get(card.id);
  return transaction(db, () => {
    const add = db.prepare('INSERT OR IGNORE INTO media VALUES(?,?)');
    for (const [hash, bytes] of blobs) add.run(hash, bytes);
    const ref = db.prepare('INSERT OR IGNORE INTO media_refs VALUES(?,?)');
    for (const hash of Object.values(card.checksums)) ref.run(card.id, hash);
    db.prepare('INSERT OR IGNORE INTO revisions VALUES(?,?,?)').run(card.id, revision, JSON.stringify(card));
    db.prepare('INSERT OR REPLACE INTO entries VALUES(?,?,?,?,?,?)').run(
      card.id,
      card.provider,
      siteKey(card.url),
      fingerprint,
      revision,
      Date.now(),
    );
    if (prior?.revision === revision) return 'unchanged';
    db.prepare('DELETE FROM lookup WHERE id=?').run(card.id);
    db.prepare('INSERT INTO lookup VALUES(?,?,?,?)').run(
      card.id,
      tokenize([card.id, card.name, siteKey(card.url)].join(' ')).join(' '),
      tokenize(
        [card.provider, card.style, ...card.tags, card.question, ...Object.keys(card.images)].join(' '),
      ).join(' '),
      tokenize(Object.values(card.design).flat(Infinity).join(' ')).join(' '),
    );
    return prior ? 'updated' : 'added';
  });
}
export function removeCard(db, id) {
  transaction(db, () => {
    for (const table of ['lookup', 'entries', 'revisions', 'media_refs'])
      db.prepare('DELETE FROM ' + table + ' WHERE id=?').run(id);
    db.exec('DELETE FROM media WHERE NOT EXISTS (SELECT 1 FROM media_refs WHERE media_refs.hash=media.hash)');
  });
}
export function cardById(db, id, revision) {
  const row = revision
    ? db.prepare('SELECT card,revision FROM revisions WHERE id=? AND revision=?').get(id, revision)
    : db
        .prepare('SELECT r.card,r.revision FROM entries e JOIN revisions r USING(id,revision) WHERE e.id=?')
        .get(id);
  return row && materialize(row);
}
function materialize(row) {
  const card = { ...JSON.parse(row.card), revision: row.revision };
  const profile = Object.hasOwn(storyProfiles, card.id) ? storyProfiles[card.id] : null;
  if (profile && card.checksums?.desktop === profile.checksum) card.story = profile;
  return card;
}

function searchStories(db, query, { limit, provider, paired }) {
  const tokens = tokenize(query, true).slice(0, 48);
  const candidates = Object.keys(storyProfiles).flatMap(id => {
    const card = cardById(db, id);
    if (!card?.story || (provider && card.provider !== provider) || (paired && !card.images?.mobile)) return [];
    const { tags, thesis, sections, handoffs } = card.story;
    const name = tokenize(card.id + ' ' + card.name);
    const facets = tokenize(tags.join(' '));
    const text = tokenize([thesis, ...sections.flatMap(Object.values), ...handoffs.flatMap(Object.values)].join(' '));
    const score = tokens.reduce((sum, word) => sum + (name.includes(word) ? 10 : facets.includes(word) ? 5 : text.includes(word) ? 1 : 0), 0);
    return !query.trim() || score ? [{ card, score }] : [];
  });
  return candidates.sort((a, b) => b.score - a.score || Number(b.card.story.coverage === 'full') - Number(a.card.story.coverage === 'full'))
    .slice(0, limit).map(({card}) => card);
}

export function searchCards(db, query, { limit = 12, provider = '', paired = false, story = false } = {}) {
  if (story) return searchStories(db, query, {limit, provider, paired});
  const tokens = tokenize(query, true).slice(0, 48);
  const match = tokens.map((t) => '"' + t.replaceAll('"', '""') + '"').join(' OR ');
  const conditions = [],
    args = [];
  if (query.trim() && !match) return [];
  if (match) {
    conditions.push('lookup MATCH ?');
    args.push(match);
  }
  if (provider) {
    conditions.push('e.provider=?');
    args.push(provider);
  }
  if (paired)
    conditions.push(
      "json_type(r.card,'$.images.mobile') IS NOT NULL AND json_type(r.card,'$.images.desktop') IS NOT NULL",
    );
  const sql =
    'SELECT r.card,r.revision,e.site FROM ' +
    (match ? 'lookup JOIN entries e ON lookup.id=e.id' : 'entries e') +
    ' JOIN revisions r ON r.id=e.id AND r.revision=e.revision ' +
    (conditions.length ? 'WHERE ' + conditions.join(' AND ') : '') +
    (match ? ' ORDER BY (e.id=?) DESC,bm25(lookup,0,12,6,1),e.id' : ' ORDER BY e.id') +
    ' LIMIT ?';
  if (match) args.push(query.normalize('NFKC').trim().toLowerCase());
  const seen = new Set(),
    rows = [];
  for (const r of db.prepare(sql).all(...args, Math.min(1000, limit * 5))) {
    const domain = r.site.split('/')[0];
    if (seen.has(domain)) continue;
    rows.push(materialize(r));
    seen.add(domain);
    if (rows.length === limit) break;
  }
  return rows;
}
export function websiteCount(db) {
  return db.prepare("SELECT COUNT(DISTINCT substr(site,1,instr(site||'/', '/')-1)) AS n FROM entries").get()
    .n;
}
export function collectionStatus(db) {
  return {
    sources: db.prepare('SELECT provider,COUNT(*) AS cards FROM entries GROUP BY provider').all(),
    sites: websiteCount(db),
    revisions: db.prepare('SELECT COUNT(*) AS n FROM revisions').get().n,
    media: db.prepare('SELECT COUNT(*) AS items,COALESCE(SUM(length(data)),0) AS bytes FROM media').get(),
    nextSqrapPage: state(db, 'sqrap-page', 1),
    lastSync: state(db, 'last-sync'),
  };
}
