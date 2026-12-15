// Serialized into both the isolated composition and the interactive prototype.
// Measure visible glyphs, including line breaks inside nested emphasis spans.
export function measureHeadline(selector) {
  const { document, NodeFilter, getComputedStyle, innerWidth, innerHeight } = globalThis;
  const el = document.querySelector(selector);
  if (!el) return null;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const lines = [];
  let largest, size = 0;
  for (let node = walker.nextNode(), budget = 320; node && budget > 0; node = walker.nextNode()) {
    const style = getComputedStyle(node.parentElement);
    if (style.visibility !== 'visible' || !node.parentElement.getClientRects().length) continue;
    let start = 0;
    for (const ch of node.data) {
      if (--budget < 0) break;
      const end = start + ch.length;
      range.setStart(node, start);
      range.setEnd(node, end);
      start = end;
      if (!ch.trim()) continue;
      const rect = range.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const y = rect.top + rect.height / 2;
      const line = lines.find(row => Math.abs(row.y - y) < rect.height * .45);
      if (line) line.count++;
      else lines.push({ y, count: 1 });
      if (parseFloat(style.fontSize) > size) {
        largest = style;
        size = parseFloat(style.fontSize);
      }
    }
  }
  if (!largest) return null;
  const weight = Number(largest.fontWeight);
  const leading = parseFloat(largest.lineHeight);
  const lineHeight = leading ? Math.round(100 * leading / size) / 100 : null;
  const han = /\p{Script=Han}/u.test(el.innerText);
  const narrow = innerWidth < 640;
  const counts = lines.sort((a, b) => a.y - b.y).map(row => row.count);
  const risks = [];
  if (counts.length > 1 && counts.at(-1) <= (han ? 2 : 3) && counts.at(-2) > 4) risks.push('short-final-line');
  if (han && size > (narrow ? 30 : 52) && weight >= 700 && lineHeight && lineHeight < 1.18) risks.push('dense-display');
  if (counts.length > (narrow ? 3 : 2) && el.getBoundingClientRect().height > innerHeight * .24) risks.push('dominant-block');
  return { script: han ? 'han' : 'other', size: Math.round(size), weight, lineHeight, counts, risks };
}

export const headlineGuide = 'On public pages lead with the product promise and primary next step. Keep the demo task, example numbers and QA results subordinate unless the brief explicitly makes one the subject. Establish the product before asking visitors to try the example. Tune each language separately. For Chinese try 44–48px desktop, 26–28px narrow, weight 550–600 and line height 1.2–1.3 as starting points. Use optical weight, balanced phrase breaks and room for the product. Avoid isolated final characters. For English fit actual words and line lengths independently. These are starting points, not universal caps.';
