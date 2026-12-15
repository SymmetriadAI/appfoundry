export async function measureReadability(page, captureOptions, options) {
  const backdrop = await page.screenshot({ ...captureOptions,
    style: '* { -webkit-text-fill-color: transparent !important; text-shadow: none !important } svg text, svg tspan { fill: transparent !important; stroke: none !important }',
  });
  return page.evaluate(auditReadability, { ...options, backdrop: backdrop.toString('base64') });
}

// Serialized into Chromium by Playwright. All DOM and color measurements use the rendered page.
export async function auditReadability({ primaryAction, viewport, locale, surface, pageId, evalQuickstart, backdrop, maxHeight = 8000, protocolVersion = 34 }) {
  let pixels;
  if (backdrop) {
    const image = new Image();
    image.src = 'data:image/png;base64,' + backdrop;
    await image.decode();
    const frame = document.createElement('canvas');
    frame.width = image.naturalWidth;
    frame.height = image.naturalHeight;
    const context = frame.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    pixels = context.getImageData(0, 0, frame.width, frame.height);
  }
  const detailed = protocolVersion >= 34;
  const native = viewport === 'native';
  const findings = [];
  const seen = new Set();
  const add = (severity, code, element, detail) => {
    const text = (element?.textContent?.trim() || element?.getAttribute('aria-label') ||
      (element?.matches('input,textarea,select') ? element.localName + (element.type ? ':' + element.type : '') : ''))
      .replace(/\s+/g, ' ').slice(0, 80);
    const key = [code, text, detail].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ severity, code, ...(text && { text }), detail });
  };
  const style = new WeakMap();
  const css = element => {
    if (!style.has(element)) style.set(element, getComputedStyle(element));
    return style.get(element);
  };
  // checkVisibility and client rects include clipped, focus-only skip links.
  // Only suppress a subtree when the computed clip has no painted area.
  const clipped = new WeakMap();
  function fullyClipped(element) {
    if (!element) return false;
    if (clipped.has(element)) return clipped.get(element);
    const { clipPath, clip, position } = css(element);
    let empty = false;
    const inset = /^inset\(([^)]+)\)/.exec(clipPath);
    if (inset) {
      const offsets = inset[1].split(' round ')[0].trim().split(/\s+/).map(value =>
        value.endsWith('%') ? parseFloat(value) : parseFloat(value) === 0 ? 0 : NaN);
      const [top, right = top, bottom = top, left = right] = offsets;
      empty = top + bottom >= 100 || left + right >= 100;
    }
    if (clip.startsWith('rect(') && (position === 'absolute' || position === 'fixed')) {
      const [top, right, bottom, left] = clip.slice(5, -1).split(',').map(parseFloat);
      empty ||= bottom <= top || right <= left;
    }
    empty ||= fullyClipped(element.parentElement);
    clipped.set(element, empty);
    return empty;
  }
  const isVisible = element => !fullyClipped(element) && element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    element.getBoundingClientRect().width > 1 && element.getBoundingClientRect().height > 1;
  const initialView = rect => rect.top >= -1 && rect.bottom <= innerHeight + 1 &&
    rect.left >= -1 && rect.right <= innerWidth + 1;
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const colorCache = new Map();
  const rgba = value => {
    if (!colorCache.has(value)) {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = value;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      colorCache.set(value, [r, g, b, a / 255]);
    }
    return colorCache.get(value);
  };
  const composite = (fg, bg) => bg.slice(0, 3).map((value, i) => fg[i] * fg[3] + value * (1 - fg[3]));
  const luminance = rgb => rgb.reduce((sum, value, i) => {
    const c = value / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
  const background = element => {
    const colors = [];
    for (let current = element; current; current = current.parentElement) {
      const layer = css(current);
      if (layer.backgroundImage !== 'none' || layer.backdropFilter !== 'none' ||
          layer.mixBlendMode !== 'normal' || Number(layer.opacity) !== 1) return null;
      const color = rgba(layer.backgroundColor);
      colors.push(color);
      if (color[3] === 1) break;
    }
    return colors.reduceRight((under, over) => composite(over, under), [255, 255, 255]);
  };
  const headings = [...document.querySelectorAll('h1')];
  const h1s = headings.filter(isVisible);
  if (!native && (headings.length !== 1 || h1s.length !== 1)) {
    add('error', 'heading-count', null, `Expected one H1 and for it to be visible; found ${headings.length} total, ${h1s.length} visible.`);
  }
  const heading = h1s[0];
  if (heading) {
    if (parseFloat(css(heading).fontSize) < parseFloat(css(document.body).fontSize) * 1.4) {
      add('warning', 'heading-scale', heading, 'Check that weight, spacing or placement distinguishes this compact H1 from body text.');
    }
    if (viewport !== 'tablet' && !initialView(heading.getBoundingClientRect())) {
      add('warning', 'heading-fold', heading, 'Show the full heading in the first viewport.');
    }
  }
  const controls = [...document.querySelectorAll('button, a[href], input[type=submit], [role=button]')].filter(isVisible);
  const primary = controls.filter(element => element.hasAttribute('data-primary-action'));
  if (primaryAction && primary.length !== 1) {
    add('error', 'primary-action', primary[0], 'Mark one visible control with data-primary-action.');
  } else if (primaryAction && viewport !== 'tablet' && !initialView(primary[0].getBoundingClientRect())) {
    add('warning', 'primary-action', primary[0], 'Check whether the primary action needs to be above the fold.');
  }
  if (!native && !primaryAction && primary.length) add('error', 'primary-action', primary[0], 'The page declares no primary action.');
  const emphasized = controls.filter(element => {
    if (!initialView(element.getBoundingClientRect()) || element.closest('header,nav,[role=tablist]')) return false;
    const appearance = css(element);
    return element.hasAttribute('data-primary-action') || appearance.backgroundImage !== 'none' ||
      rgba(appearance.backgroundColor)[3] > .8;
  });
  if (emphasized.length > 1) add('warning', 'competing-actions', emphasized[1], 'Check that the primary action remains visually distinct from nearby filled controls.');
  if (heading && primary[0]) {
    const a = heading.getBoundingClientRect(), b = primary[0].getBoundingClientRect();
    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 &&
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) {
      add('error', 'focus-overlap', primary[0], 'The primary action overlaps the heading.');
    }
  }

  if (locale && !new RegExp('^' + locale + '(?:-|$)', 'i').test(document.documentElement.lang)) {
    add('error', 'document-language', null, `Set the HTML lang attribute to ${locale}.`);
  }
  if (surface === 'landing') {
    if (evalQuickstart?.length) {
      const href = primary[0]?.getAttribute('href');
      const target = href?.startsWith('#') ? document.getElementById(href.slice(1)) : null;
      const region = target && (target.closest('section,article,[role=region]') ?? target);
      const text = region?.innerText?.replace(/\\\r?\n/g, ' ').replace(/\s+/g, ' ') ?? '';
      if (!target || !isVisible(target) || !evalQuickstart.every(command => text.includes(command))) {
        add('error', 'quickstart-destination', primary[0], 'The primary link must reach the visible setup section containing the supplied workbench and MCP commands.');
      }
      if (viewport === 'desktop') {
        const evidence = [...document.querySelectorAll('pre,code,samp,kbd')].some(node =>
          !region?.contains(node) && isVisible(node) && initialView(node.getBoundingClientRect()) && node.innerText?.trim());
        if (!evidence) add('warning', 'hero-artifact', heading,
          'Check the initial desktop hero for an inspectable developer artifact. Show a supplied command or code excerpt using semantic HTML alongside any diagram or checklist.');
      }
    }
    const groups = new Map();
    const globalNav = 'header, nav, footer, [role=banner], [role=navigation], [role=contentinfo]';
    const variants = new Set([pageId + '.html', pageId + '.en.html']);
    for (const control of document.querySelectorAll('a[href],button,select,[role=button],[role=combobox]')) {
      if (!isVisible(control)) continue;
      const marked = control.closest('[data-locale-switcher]');
      const name = control.textContent.trim() || control.getAttribute('aria-label') || '';
      const target = control.getAttribute('href')?.split(/[?#]/)[0].replace(/^\.\//, '');
      const languageLink = control.matches('a[href]:not([download])') && variants.has(target) &&
        (control.hasAttribute('hreflang') || /^(English|中文|简体中文|EN|ZH(?:-CN)?)$/i.test(name));
      if (!marked && !languageLink) continue;
      const landmark = control.closest(globalNav);
      if (!landmark || control.closest('main, article, section, [role=main], [role=article]')) {
        add('error', 'locale-switcher-placement', control, 'Move the language switch to the global header, navigation or footer.');
      }
      const group = marked || control.closest('[role=group]') || landmark || control;
      if (!groups.has(group)) groups.set(group, new Set());
      if (languageLink) {
        const targets = groups.get(group);
        if (targets.has(target)) add('error', 'locale-switcher-count', control, 'The language switcher repeats the same language link.');
        targets.add(target);
      }
    }
    if (groups.size > 1 || (locale && groups.size === 0)) {
      add('error', 'locale-switcher-count', null, `Expected one visible global language switcher; found ${groups.size}.`);
    }
  }
  for (const img of document.images) {
    if (img.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && (!img.complete || !img.naturalWidth)) {
      add('error', 'broken-image', img, `Image could not be decoded: ${(img.getAttribute('alt') || img.getAttribute('src') || 'unnamed').slice(0, 120)}.`);
    }
  }
  if (document.documentElement.scrollWidth > innerWidth + 2 || document.documentElement.scrollHeight > maxHeight) {
    add('error', 'document-overflow', null, `Rendered document is ${document.documentElement.scrollWidth} × ${document.documentElement.scrollHeight}px.`);
  }

  if (detailed && (viewport === 'narrow' || native)) {
    const targets = 'button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab],[role=checkbox],[role=switch]';
    for (const element of document.querySelectorAll(targets)) {
      if (!isVisible(element) || element.matches(':disabled,[aria-disabled=true]') ||
          element.closest('[inert],[aria-hidden=true]') || element.matches('p a') && css(element).display === 'inline') continue;
      // Native labels enlarge the actual clickable region for compact inputs.
      const boxes = [element, ...(element.labels ?? [])].filter(isVisible).map(el => el.getBoundingClientRect());
      if (boxes.some(rect => rect.width >= 43.5 && rect.height >= 43.5)) continue;
      const { width, height } = boxes[0];
      add('warning', 'touch-target', element, `Hit area is ${Math.round(width)} × ${Math.round(height)}px. Check the space for a 44 × 44px target.`);
    }
  }
  if (detailed) {
    for (const element of document.querySelectorAll('body *')) {
      if (!element.clientWidth || element.scrollWidth <= element.clientWidth + 2 ||
          !['hidden', 'clip'].includes(css(element).overflowX) || css(element).textOverflow === 'ellipsis' ||
          element.closest('[aria-hidden=true],[data-intentional-truncate]') || !isVisible(element)) continue;
      if (!element.querySelector('button,a[href],input,select,textarea,table,[role=button],[role=grid]')) continue;
      add('warning', 'container-overflow', element, `Inner content is ${element.scrollWidth - element.clientWidth}px wider than its clipping container. Check the last column or action.`);
    }
  }
  const range = document.createRange();
  const lines = new Map();
  const textRects = [];
  function checkType(element, textStyle, rects = [element.getBoundingClientRect()]) {
    const fontSize = parseFloat(textStyle.fontSize);
    if (fontSize < 12) add('warning', 'small-text', element, `Rendered type is ${fontSize}px. Check small labels at their actual size.`);
    const ink = element instanceof SVGElement ? textStyle.fill : textStyle.color;
    if (ink === 'none') return;
    if (detailed && (textStyle.backgroundClip === 'text' || textStyle.mixBlendMode !== 'normal')) {
      complexBackgrounds++;
      return;
    }
    const color = rgba(ink);
    const minimum = fontSize >= 24 || (fontSize >= 18.66 && Number(textStyle.fontWeight) >= 700) ? 3 : 4.5;
    // Check distinct lines independently. A hard-to-read final line must not
    // disappear in an average over a long paragraph. Bound work per text node.
    const spans = detailed ? rects.length <= 5 ? rects : [0, .25, .5, .75, 1].map(f => rects[Math.round(f * (rects.length - 1))]) : [rects[0]];
    let lowest = Infinity;
    let outlier = false;
    for (const rect of spans) {
      const ratios = [];
      const across = detailed && pixels && rect.width >= 12 ? [.1, .3, .5, .7, .9] : [.5];
      for (const u of across) for (const v of detailed && pixels ? [.3, .5, .7] : [.5]) {
        const x = Math.floor(scrollX + rect.left + rect.width * u);
        const y = Math.floor(scrollY + rect.top + rect.height * v);
        const offset = pixels && (y * pixels.width + x) * 4;
        const bg = pixels && x >= 0 && y >= 0 && x < pixels.width && y < pixels.height
          ? pixels.data.subarray(offset, offset + 3) : background(element);
        if (!bg) continue;
        const fg = luminance(composite(color, bg));
        const under = luminance(bg);
        ratios.push((Math.max(fg, under) + .05) / (Math.min(fg, under) + .05));
      }
      if (!ratios.length) { complexBackgrounds++; continue; }
      ratios.sort((a, b) => a - b);
      lowest = Math.min(lowest, ratios[Math.floor(ratios.length * .25)]);
      if (ratios[0] < minimum) outlier = true;
    }
    if (lowest < minimum) add('error', 'text-contrast', element, `${lowest.toFixed(2)}:1. Requires ${minimum}:1.`);
    else if (outlier) add('warning', 'local-contrast', element, 'Inspect isolated low contrast over the artwork. Preserve the surrounding composition.');
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let samples = 0;
  let complexBackgrounds = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent.trim();
    const element = node.parentElement;
    if (!text || element.closest('style,script,svg title,svg desc,template,[hidden],[aria-hidden=true],.sr-only') || !isVisible(element)) continue;
    range.selectNodeContents(node);
    const fragments = [...range.getClientRects()].filter(rect => rect.width > 1 && rect.height > 1);
    if (!fragments.length) continue;
    samples++;
    const textStyle = css(element);
    const fontSize = parseFloat(textStyle.fontSize);
    checkType(element, textStyle, fragments);
    if (element.matches('p') && text.length >= 30 && fontSize < 14) {
      add('warning', 'small-body', element, `Rendered paragraph is ${fontSize}px; body copy needs at least 14px.`);
    }
    if (textRects.length < 1_500) textRects.push(...fragments.map(rect => ({ element, rect })));

    const button = element.closest('[data-primary-action]');
    if (button) {
      const tops = lines.get(button) ?? [];
      tops.push(...fragments.map(rect => rect.top + rect.height / 2));
      lines.set(button, tops);
    }
    let scrollX = false, scrollY = false;
    for (let parent = element; parent && parent !== document.body; parent = parent.parentElement) {
      const computed = css(parent);
      // A display:contents wrapper has no box. Its zero rect cannot clip
      // rendered descendants, but a real outer container still can.
      if (computed.display === 'contents') continue;
      scrollX ||= ['auto', 'scroll'].includes(computed.overflowX) && parent.scrollWidth > parent.clientWidth;
      scrollY ||= ['auto', 'scroll'].includes(computed.overflowY) && parent.scrollHeight > parent.clientHeight;
      const clipX = !scrollX && ['hidden', 'clip'].includes(computed.overflowX);
      const clipY = !scrollY && ['hidden', 'clip'].includes(computed.overflowY);
      if (!clipX && !clipY) continue;
      const bounds = parent.getBoundingClientRect();
      if (fragments.some(rect => (clipX && (rect.left < bounds.left - 2 || rect.right > bounds.right + 2)) ||
        (clipY && (rect.top < bounds.top - 2 || rect.bottom > bounds.bottom + 2)))) {
        add((parent.hasAttribute('data-intentional-truncate') || computed.textOverflow === 'ellipsis') ? 'warning' : 'error', 'clipped-text', element,
          'Text extends outside a clipping container.');
        break;
      }
    }
    if (viewport === 'desktop' && element.matches('p') && text.length > 100) {
      canvas.font = `${textStyle.fontSize} ${textStyle.fontFamily}`;
      const measure = canvas.measureText('0').width * 75;
      if (element.clientWidth - parseFloat(textStyle.paddingInlineStart) - parseFloat(textStyle.paddingInlineEnd) > measure + 2) {
        add('warning', 'long-measure', element, 'Continuous prose spans more than 75ch.');
      }
    }
    if (fragments.length > 1) {
      const previous = fragments.at(-2), last = fragments.at(-1);
      if (last.top > previous.top + 4 && last.width < fontSize * 1.9) {
        add('warning', 'short-last-line', element, 'Inspect the final line for isolated characters or broken words.');
      }
    }
  }
  for (const control of document.querySelectorAll('input:not([type=hidden]),textarea,select')) {
    // These values are submitted, never painted as text. Their labels are
    // already measured by the text walker, including labels wrapping inputs.
    if (control.matches('input') && ['radio', 'checkbox', 'range', 'color', 'image'].includes(control.type)) continue;
    if (isVisible(control) && (control.value.trim() || control.placeholder)) {
      samples++;
      checkType(control, css(control));
    }
  }
  // Compare text boxes in nearby rows. A meaningful intersection catches layered text
  // without reporting adjacent glyphs, parent/child boxes or inline superscripts.
  textRects.sort((a, b) => a.rect.top - b.rect.top);
  for (const [index, a] of textRects.entries()) {
    for (let i = index + 1; i < textRects.length && textRects[i].rect.top < a.rect.bottom; i++) {
      const b = textRects[i];
      if (a.element.contains(b.element) || b.element.contains(a.element)) continue;
      const overlapX = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
      const overlapY = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
      if (overlapX > 5 && overlapY > Math.min(a.rect.height, b.rect.height) * .55) {
        add('error', 'overlapping-text', b.element, 'Text boxes overlap across distinct elements.');
        break;
      }
    }
  }
  for (const [element, tops] of lines) {
    if (Math.max(...tops) - Math.min(...tops) > parseFloat(css(element).fontSize) * .8) {
      add('warning', 'wrapped-action', element, 'Keep the button label on one line.');
    }
  }
  if (!samples) add('error', 'text-samples', null, 'The page has no measurable, visible text.');
  if (complexBackgrounds) add('warning', 'complex-backgrounds', null, `Visually check text on ${complexBackgrounds} gradient, image or translucent backgrounds.`);
  const errors = findings.filter(item => item.severity === 'error');
  return { samples, errors: errors.length, warnings: findings.length - errors.length, findings: [...errors, ...findings.filter(item => item.severity === 'warning')].slice(0, 36) };
}
