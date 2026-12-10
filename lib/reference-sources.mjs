import { catalog } from './landing-library.mjs';
import { digest, siteKey } from './reference-store.mjs';

const awesomeRepo = 'jays0606/awesome-web-design-references',
  tasteRepo = 'ethanplusai/designtaste';
const raw = (repo, rev, path) => 'https://raw.githubusercontent.com/' + repo + '/' + rev + '/' + path;
const gh = (repo, path) => 'https://api.github.com/repos/' + repo + '/' + path;
const fields = (s, key) =>
  s
    .split('\n')
    .find((line) => line.startsWith('- ' + key + ': '))
    ?.slice(key.length + 4)
    .trim() || '';
function http(url) {
  siteKey(url);
  return url;
}
function under(value, prefix) {
  if (!value.startsWith(prefix) || value.includes('..') || !/^[\w./-]+$/.test(value))
    throw Error('Unexpected archive path ' + value);
  return value;
}
function identity(provider, upstreamId, url) {
  const seed = catalog.cases.find(
    (e) => e.provider === provider && (e.id === upstreamId || siteKey(e.url) === siteKey(url)),
  );
  return { id: seed?.id || provider + '-' + upstreamId, seed };
}
function entry(provider, key, url, name, meta) {
  const { id, seed } = identity(provider, key, http(url));
  return {
    id,
    provider,
    url,
    name,
    style: meta.style || seed?.style || '',
    tags: [...new Set([...(seed?.tags ?? []), ...(meta.tags ?? [])])],
    question: seed?.question || '',
    source: meta.source,
    date: meta.date,
    images: meta.images,
    checksums: meta.checksums ?? {},
    ...(meta.motion ? { motion: meta.motion } : {}),
    design: meta.design,
  };
}
async function revision(io, repo) {
  const record = await io.json(gh(repo, 'commits/main'));
  if (!/^[\da-f]{40}$/.test(record.sha)) throw Error('Missing archive commit');
  return record.sha;
}
export async function githubInventory(provider, io) {
  const repo = provider === 'awesome' ? awesomeRepo : tasteRepo,
    rev = await revision(io, repo);
  const path = provider === 'awesome' ? 'REFERENCES.json' : 'apps/gallery/sites.json';
  const list = await io.json(raw(repo, rev, path));
  if (provider === 'designtaste') {
    if (!Array.isArray(list) || !list.length) throw Error('Empty DesignTaste inventory');
    return list
      .filter((row) => row.category !== '404 pages')
      .map((r) => {
        const image = raw(repo, rev, 'apps/gallery/' + under(r.image, 'assets/'));
        if (!/^[a-f0-9]{64}$/.test(r.captureSha256)) throw Error('Missing image checksum for ' + r.id);
        const card = entry(provider, r.id, r.url, r.name, {
          style: r.theme,
          tags: [r.category, ...r.tags],
          date: r.capturedAt,
          source: 'https://github.com/' + repo + '/blob/' + rev + '/' + path,
          images: { desktop: image },
          checksums: { desktop: r.captureSha256 },
          design: {
            observation: r.observation,
            purpose: r.description,
            adaptation: r.lesson ?? '',
            caution: r.caution ?? '',
            coverage: r.captureMethod || 'Archived desktop capture',
            sections: [],
          },
        });
        const { rank, ...stable } = r;
        return { id: card.id, fingerprint: digest(JSON.stringify(stable)), load: async () => card };
      });
  }
  const tree = await io.json(gh(repo, 'git/trees/' + rev + '?recursive=1'));
  if (tree.truncated || !list.references?.length) throw Error('Incomplete Awesome inventory');
  const branches = new Map(tree.tree.map((node) => [node.path, node.sha]));
  return list.references
    .filter((r) => r.evidence?.path)
    .map((r) => {
      const folder = under(r.evidence.path, 'evidence/'),
        base = raw(repo, rev, folder + '/');
      const subtree = branches.get(folder);
      if (!subtree) throw Error('Missing evidence tree ' + folder);
      const id = identity(provider, r.id, r.url).id;
      return {
        id,
        fingerprint: digest(JSON.stringify([r, subtree])),
        load: async () => {
          const a = await io.json(base + 'analysis.json');
          const available = new Set(r.evidence.files);
          const views = {
            hero: 'desktop-intro.jpg',
            desktop: 'desktop-full.jpg',
            mobile: 'mobile-full.jpg',
            scroll: 'desktop-scroll.jpg',
          };
          const images = Object.fromEntries(
            Object.entries(views)
              .filter(([, file]) => available.has(file))
              .map(([k, v]) => [k, base + v]),
          );
          return entry(provider, r.id, r.url, r.name, {
            style: r.style,
            tags: [r.suitable_for],
            date: r.evidence.captured_at,
            source: 'https://github.com/' + repo + '/tree/' + rev + '/' + folder,
            images,
            motion: available.has('desktop-scroll.mp4') ? base + 'desktop-scroll.mp4' : null,
            design: {
              observation: r.observation,
              purpose: r.suitable_for,
              sections: (a.section_sequence ?? []).map((s) => s.section + ' — ' + s.what_it_does),
              adaptation: a.adaptable_ideas ?? [],
              caution: [r.avoid, ...(a.capture_issues ?? [])],
              mobile: a.mobile ?? '',
              motion: (a.motion ?? []).map((m) => m.where + ' / ' + m.trigger + ' — ' + m.observed),
              coverage: r.limitations,
            },
          });
        },
      };
    });
}

export async function sqrapInventory(io, page) {
  const feed = await io.text('https://www.sqrap.com/designs.md' + (page === 1 ? '' : '?page=' + page));
  const pageInfo = feed.match(/page (\d+) of (\d+)/i);
  if (!pageInfo || Number(pageInfo[1]) !== page) throw Error('Invalid Sqrap page ' + page);
  const results = [];
  for (const match of feed.matchAll(
    /^### \d+\. (.+?) \(([^)]+)\)\s*\n([\s\S]*?)(?=^### |^## |(?![\s\S]))/gm,
  )) {
    const [, name, , body] = match,
      url = fields(body, 'Source'),
      source = fields(body, 'Details');
    if (
      !/^https:\/\/www\.sqrap\.com\/designs\/[a-z\d.-]+\.md$/i.test(source) ||
      !url ||
      !fields(body, 'Thumbnail (Home, desktop)')
    )
      continue;
    const key = new URL(source).pathname.split('/').pop().slice(0, -3);
    const id = identity('sqrap', key, url).id;
    results.push({
      id,
      source,
      fingerprint: digest(
        JSON.stringify([
          name,
          fields(body, 'Style'),
          fields(body, 'Industry'),
          fields(body, 'Tagline'),
          fields(body, 'Theme'),
          fields(body, 'Thumbnail (Home, desktop)'),
          source,
        ]),
      ),
      load: () => sqrapDetail(io, source, id),
    });
  }
  if (!/^## Designs/m.test(feed) || !/^### \d+\./m.test(feed))
    throw Error('Unreadable Sqrap feed page ' + page);
  return { results, last: Number(pageInfo[2]) };
}
export async function sqrapDetail(io, source, id) {
  if (!/^https:\/\/www\.sqrap\.com\/designs\/[a-z\d.-]+\.md$/i.test(source))
    throw Error('Invalid Sqrap details URL');
  const doc = await io.text(source);
  const name = doc.match(/^# (.+?) \([^\n]+\) [—-] Sqrap/m)?.[1];
  const url = fields(doc, 'Source');
  const home = doc.match(/^### [^\n]+? [—-] \/ \(desktop\)\s*\n([\s\S]*?)(?=^### |^## |(?![\s\S]))/m)?.[1];
  if (!home || !name || !fields(home, 'Thumbnail')) throw Error('No desktop Home capture at ' + source);
  const tags = [fields(doc, 'Industry'), fields(home, 'Theme'), ...fields(doc, 'Style').split(/,\s*/)].filter(
    Boolean,
  );
  const judge = (doc.split('## Design judge')[1] || '').split('## Pages')[0];
  const sections = fields(home, 'Sections, top to bottom');
  const card = entry('sqrap', new URL(source).pathname.split('/').pop().slice(0, -3), url, name, {
    style: fields(doc, 'Style'),
    tags,
    source,
    date: fields(doc, 'Captured').slice(0, 10),
    images: { thumbnail: fields(home, 'Thumbnail') },
    design: {
      observation: judge
        .split('\n')
        .filter((l) => l.startsWith('- '))
        .map((l) => l.slice(2)),
      purpose: fields(doc, 'Tagline'),
      sections: sections && sections !== '—' ? [sections] : [],
      palette: fields(home, 'Palette'),
      coverage: 'Desktop home thumbnail; design notes attributed to Sqrap.',
    },
  });
  return { ...card, id };
}
