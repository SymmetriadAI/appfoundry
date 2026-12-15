import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChromium } from '../../../lib/browser-host.mjs';

const directory = fileURLToPath(new URL('.', import.meta.url));
const catalog = JSON.parse(await readFile(join(directory, 'catalog.json'), 'utf8'));
const output = resolve(process.argv[2] ?? join(directory, 'images'));
const ids = process.argv.slice(3);
const selected = ids.length ? catalog.filter(style => ids.includes(style.id)) : catalog;
if (new Set(ids).size !== selected.length && ids.length) throw new Error('Unknown style sample ID.');
const scratch = await mkdtemp(join(tmpdir(), 'appfoundry-style-images-'));
const escape = value => String(value).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);
const bars = (values = [35, 58, 42, 79, 62, 88, 73, 95]) =>
  `<div class="bars">${values.map(value => `<i style="height:${value}%"></i>`).join('')}</div>`;
const lines = `<div class="lines"><i></i><i></i><i></i></div>`;
const button = text => `<b class="demo-button">${text}</b>`;
const tag = text => `<span class="demo-tag">${text}</span>`;
const top = (brand, links = 'Work　About　Contact') => `<div class="sample-nav"><b>${brand}</b><span>${links}</span></div>`;
const stats = (labels, values) => `<div class="stats">${labels.map((label, i) =>
  `<div><small>${label}</small><strong>${values[i]}</strong></div>`).join('')}</div>`;
const tiles = items => `<div class="tiles">${items.map(item => `<div>${item}</div>`).join('')}</div>`;
const table = (rows, headers = ['Series', 'Value', 'State']) =>
  `<table><thead><tr>${headers.map(label => `<th>${label}</th>`).join('')}</tr></thead><tbody>${rows.map(columns =>
    `<tr>${columns.map(text => `<td>${text}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

const compositions = {
  minimalism: `<section class="folio">${top('STILL.', 'Index　Info')}<div class="minimal-copy"><small>OBJECTS FOR DAILY USE</small><h1>Keep only<br>what matters.</h1>${button('View collection →')}</div><div class="minimal-form"></div></section>`,
  swiss: `<section class="folio swiss-sheet">${top('FORM / 07', 'Zürich　 /　 1958–Now')}<div class="swiss-grid"><small>01 / EXHIBITION<br>Type, order &amp; clarity</small><h1>Grid<br>in use.</h1><div class="swiss-block">07</div></div><div class="swiss-footer">FORM AND FUNCTION <span>EXHIBITION / 03–17 JUNE</span></div></section>`,
  'flat-design': `<section class="folio flat-sheet">${top('PATH', 'Routes　　Saved　　Profile')}<h1>Find your route.</h1>${tiles(['<b>↗</b>City walk', '<b>◒</b>Lakeside', '<b>◆</b>Summit'])}</section>`,
  'modern-saas': `<section class="folio product-sheet">
    <div class="product-head"><div><small>接力 / 设计团队</small><h1>交付项目</h1></div>${button('+ 新建项目')}</div>
    <div class="product-split">
      <div class="product-list">
        <div class="product-filter"><label>搜索项目<input value="按名称查找" readonly></label><span>全部状态 ▾</span></div>
        ${table([['门店手册','<b class="sample-status attention">待审核</b>','12 月 11 日'],['入驻指引','<b class="sample-status">制作中</b>','12 月 10 日'],['展台物料','<b class="sample-status complete">已交付</b>','12 月 8 日'],['冬季画册','<b class="sample-status complete">已交付</b>','12 月 4 日']], ['项目', '状态', '更新'])}
      </div>
      <div class="product-record"><small>项目详情</small><h2>门店手册</h2><p>审核第 3 版导视与门店陈列规范。</p><dl><dt>负责人</dt><dd>张婉</dd><dt>截止日期</dt><dd>12 月 14 日</dd></dl><span class="product-doc">查看设计稿 →</span></div>
    </div></section>`,
  'bento-grid': `<section class="folio bento-sheet">${top('FIELDKIT', 'Collection　/　01')}<div class="bento-tiles"><div><small>01 / PLAN</small><h1>Make<br>space.</h1></div><div><strong>12h</strong><small>Battery life</small></div><div><div class="bento-ring"></div></div><div><b>Designed for the field</b></div><div>↗</div></div></section>`,
  editorial: `<section class="folio editorial-sheet">${top('THE OBSERVER', 'Folio 04　　Essay &amp; Places')}<div class="editorial-body"><div><small>THE LONG READ</small><h1>Where the<br>river bends</h1><p>A quiet study of edges, seasons, and the lines we build around them.</p></div><div class="landscape"></div></div><div class="folio-foot">PLACES / DISPATCHES <span>FIELD NOTES　№ 04</span></div></section>`,
  'data-dense': `<section class="folio dense-sheet">${top('北区 · 配送运行', '● 实时　17:43 CST')}${stats(['已处理','排队中','错误率','延迟'], ['1,248','036','0.08%','142ms'])}${table([['浦东 / A1','234.02','● 正常'],['虹桥 / B2','096.13','▲ 需检查'],['闵行 / A2','315.42','● 正常'],['嘉定 / D4','160.00','● 正常'],['青浦 / C2','275.65','● 正常']], ['配送站', '平均出库 / 小时', '状态'])}</section>`,
  'warm-minimalism': `<section class="folio warm-sheet">${top('daylight', 'Journal　 Archive')}<div class="warm-body"><div><small>THURSDAY</small><h1>A little<br>time for you.</h1>${button('Open journal')}</div><div class="warm-scene"><i></i><i></i><i></i></div></div></section>`,
  glassmorphism: `<div class="glass-orb one"></div><div class="glass-orb two"></div><section class="folio glass-sheet">${top('HORIZON', 'May 10　　◌')}<div class="glass-data"><small>NORTH COAST</small><h1>18°</h1><p>Partly cloudy</p></div>${tiles(['Morning<br><b>16°</b>', 'Noon<br><b>20°</b>', 'Evening<br><b>17°</b>'])}</section>`,
  'liquid-glass': `<section class="liquid-scene"><div class="liquid-orbit"></div><div class="liquid-toolbar top"><b>Current</b><span>◈　　◎</span></div><div class="liquid-title"><small>AMONG THE ISLANDS</small><h1>Blue<br>passage</h1></div><div class="liquid-toolbar bottom"><span>◉ Explore</span><span>◒</span><span>✧</span></div></section>`,
  neumorphism: `<section class="folio soft-sheet"><small>ROOM AUDIO</small><h1>Listening room</h1><div class="soft-knob"><span></span></div><div class="soft-buttons"><b>«</b><b>▶</b><b>»</b></div></section>`,
  claymorphism: `<section class="folio clay-sheet"><div><small>PLAYROOM</small><h1>Make it<br>your own.</h1>${button('Start building')}</div><div class="clay-art"><i></i><i></i><i></i><i></i></div></section>`,
  skeuomorphism: `<section class="folio instrument-sheet">${top('FIELD RECORDER', 'SOUND / 02')}<div class="instrument-meter">${bars([25,42,59,76,85,100,60,39,74,51,23,42])}</div><div class="instrument-controls"><span>MIC GAIN</span><b class="knob"></b><b class="record"></b><b class="knob"></b><span>MONITOR</span></div></section>`,
  'paper-e-ink': `<section class="folio paper-sheet">${top('FIELD NOTES', 'No. 012　 /　 Archive')}<div class="paper-body"><div><small>JOURNAL / APRIL</small><h1>Notes on<br>slower days.</h1><p>One page at a time.<br>From a room with an open window.</p></div><div class="paper-sketch"></div></div></section>`,
  'spatial-ui': `<div class="spatial-orb"></div><section class="folio spatial-sheet">${top('STUDIO MAP', 'Scene　　Layer')}<h1>Room A</h1><div class="spatial-model"><i></i><i></i><i></i></div><div class="spatial-info">${tag('SELECTED')}<b>Light study</b><small>Layer 02</small></div></section>`,
  brutalism: `<section class="brutal-sheet">${top('INDEX // PUBLIC', 'Archive　+　Info')}<h1>UNFINISHED<br>BY DESIGN.</h1><div class="brutal-foot"><b>PROGRAMME<br>17—20 SEPT</b><b>01 See schedule　↗</b><b>02 Read notes　↗</b></div></section>`,
  'neo-brutalism': `<section class="neo-sheet">${top('HARD COPY', 'Shop　　About')}<div class="neo-content"><div><small>RISOGRAPH SERIES　/　03</small><h1>LOUD<br>ON PAPER.</h1>${button('See the prints ↗')}</div><div class="neo-shape">✸</div></div></section>`,
  'bauhaus-geometric': `<section class="folio bauhaus-sheet">${top('FORMWORK', 'STUDY / 03')}<div class="bauhaus-body"><div><small>COLOR / SHAPE / SPACE</small><h1>Study<br>in form.</h1><b>Design workshop / 01</b></div><div class="bauhaus-shapes"><i></i><i></i><i></i></div></div></section>`,
  'organic-biophilic': `<section class="folio organic-sheet">${top('UNDERSTORY', 'Species　 Journal')}<div class="organic-body"><div><small>WOODLAND STUDIES</small><h1>Room<br>to grow.</h1><p>Magnolia · Field collection</p></div><div class="leaf-art"><i></i><i></i><i></i><i></i></div></div></section>`,
  'playful-memphis-whimsical': `<section class="folio memphis-sheet">${top('JELLY CLUB', 'Events　 Activities')}<div class="memphis-icons"><i>✺</i><i>〰</i><i>▲</i><i>●</i></div><div class="memphis-copy"><small>AFTER-SCHOOL STUDIO</small><h1>MAKE<br>A MESS.</h1>${button('Join the club')}</div></section>`,
  'maximalism-collage': `<section class="collage-sheet">${top('CUT / PASTE', 'ISSUE 07　　◆')}<div class="collage-cut"><i></i><i></i><i></i></div><h1>COLLECT<br><em>IT ALL.</em></h1><div class="collage-label">07<br>PRINT FAIR <b>↗</b></div></section>`,
  'retro-futurism-y2k-vaporwave': `<section class="folio y2k-sheet">${top('FUTURE.NET', 'Welcome visitor_')}<div class="y2k-body"><div><small>✧　SYSTEM ONLINE</small><h1>Next<br>world.</h1>${button('ENTER PORTAL')}</div><div class="y2k-sonar"></div></div></section>`,
  'cyberpunk-terminal-hud': `<section class="folio hud-sheet">${top('SYS://ORBITAL', '● CONNECTED　UTC 17:43')}<div class="hud-body"><div><small>TELEMETRY / 014</small><h1>LINK<br>ONLINE</h1><p>&gt; RADIO BAND 008.4</p><p>&gt; FRAME INTEGRITY 99.2%</p></div><div class="hud-radar"></div></div><div class="hud-foot">[F1] BOOT　 [F2] SPECTRUM　 [F3] REPORT</div></section>`,
  'pixel-art-retro-arcade': `<section class="folio pixel-sheet">${top('COIN OP', '1P / READY')}<div class="pixel-body"><div><small>HIGH SCORE　004200</small><h1>MOON<br>HOPPER</h1>${button('PRESS START')}</div><div class="pixel-alien"></div></div></section>`,
  'quiet-luxury': `<section class="folio luxury-sheet">${top('M A I S O N　 O R E', 'Collection　　Atelier')}<div class="luxury-body"><div><small>STUDY IN STONE</small><h1>Objects of<br>substance.</h1><p>Discover the collection</p></div><div class="luxury-object"><i></i></div></div></section>`,
  'soft-industrial': `<section class="folio industrial-sheet">${top('FIELD / WORKS', 'Tooling　　Models　　Info')}<div class="industrial-body"><div><small>WORKSHOP　/　SERIES 03</small><h1>Made<br>to last.</h1>${button('See specifications')}</div><div class="industrial-product"><i></i><i></i><i></i></div></div><div class="folio-foot">ALUMINIUM / RUBBER <span>DIM. 120 × 64 × 48 MM</span></div></section>`,
};

const motionFrames = {
  'functional-motion': i => `<div class="frame-ui functional"><b>Filters</b>${lines}<div class="fake-pop">${i === 0 ? 'Open filters' : i === 1 ? 'Status　○' : 'Status　●'}</div></div>`,
  'snappy-motion': i => `<div class="frame-ui"><div class="frame-tabs"><b class="${i < 2 ? 'active' : ''}">List</b><b class="${i === 2 ? 'active' : ''}">Grid</b></div><div class="tab-marker"></div>${i === 2 ? '<div class="mini-grid"><i></i><i></i><i></i><i></i></div>' : lines}</div>`,
  'spring-motion': () => `<div class="bounce-track"><i></i><b></b></div>`,
  'tactile-motion': () => `<div class="press-frame"><b>Save</b></div>`,
  'fluid-motion': () => `<div class="morph-shape"><i></i><i></i></div>`,
  'ambient-motion': () => `<div class="ambient-shape"><i></i><i></i><i></i></div>`,
  'soft-spring-motion': () => `<div class="soft-track"><i></i><b></b></div>`,
  'staggered-motion': () => `<div class="stagger-stack"><i></i><i></i><i></i></div>`,
  'cinematic-motion': i => `<div class="film-frame"><i></i><i></i><i></i>${i === 2 ? '<b>THE RIDGE</b>' : ''}</div>`,
  'scroll-motion': () => `<div class="scroll-frame"><div class="scroll-track"></div><div class="scroll-landscape"><i></i><b></b><em></em></div></div>`,
  'kinetic-typography': i => `<div class="type-frame"><b>${['TYPE', 'T Y P E', 'TYPE'][i]}</b></div>`,
  'real-time-motion': i => `<div class="frame-ui real-motion"><b>Throughput　${[48,64,72][i]}</b>${bars([[16,35,23,47,29,48],[35,23,47,29,48,64],[23,47,29,48,64,72]][i])}</div>`,
  'stepped-motion': () => `<div class="steps-frame"><i></i><i></i><i></i><b></b></div>`,
  'glitch-motion': i => `<div class="glitch-frame"><b>${i === 2 ? 'SYNCED' : 'SIGNAL'}</b><i></i><i></i></div>`,
  'spatial-motion': () => `<div class="spatial-frame"><i></i><i></i><i></i></div>`,
};

function storyboard(style) {
  const frame = motionFrames[style.id];
  return `<section class="motion-board"><header><b>${escape(style.name)}</b><span>Motion study</span></header><div class="motion-frames">${style.visual.frames.map((caption, index) => `<div class="motion-step phase-${index + 1}"><div class="motion-frame">${frame(index)}</div><p><span>0${index + 1}</span> ${escape(caption)}</p></div>`).join('')}</div></section>`;
}

function sample(style, css) {
  const colors = Object.entries(style.visual).filter(([key]) =>
    ['bg', 'surface', 'ink', 'muted', 'accent', 'secondary'].includes(key));
  if (colors.length !== 6 || colors.some(([, value]) => !/^#[0-9a-f]{6}$/i.test(value))) {
    throw new Error(`Invalid sample palette for ${style.id}`);
  }
  const { onBg = style.visual.ink, onSurface = style.visual.ink, onAccent = '#FFFFFF' } = style.visual;
  const vars = [...colors, ['on-bg', onBg], ['on-surface', onSurface], ['on-accent', onAccent]]
    .map(([key, value]) => `--${key}:${value}`).join(';');
  const art = style.kind === 'ui' ? compositions[style.id] : storyboard(style);
  if (!art) throw new Error(`No sample for ${style.id}`);
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}</style><body class="${style.id}" style="${vars}">${art}</body></html>`;
}

let browser;
try {
  await mkdir(output, { recursive: true });
  browser = await launchChromium();
  const page = await browser.newPage({ viewport: { width: 960, height: 480 }, deviceScaleFactor: 1 });
  const css = await readFile(join(directory, 'samples.css'), 'utf8');
  for (const style of selected) {
    if (!/^[a-z][a-z0-9-]*$/.test(style.id)) throw new Error(`Invalid sample ID: ${style.id}`);
    await page.setContent(sample(style, css));
    await page.evaluate(() => document.fonts.ready);
    const png = join(scratch, `${style.id}.png`);
    await page.screenshot({ path: png });
    execFileSync('cwebp', ['-quiet', '-q', '88', png, '-o', join(output, `${style.id}.webp`)]);
  }
  process.stdout.write(`Rendered ${selected.length} original style samples.\n`);
} finally {
  await browser?.close();
  await rm(scratch, { recursive: true, force: true });
}
