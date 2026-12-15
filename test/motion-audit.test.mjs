import assert from 'node:assert/strict';
import { launchChromium } from '../lib/browser-host.mjs';
import test from 'node:test';
import { chromiumUnavailable } from '../test-support/browser.mjs';
import { auditMotionSnapshot, runMotionAudit } from '../lib/motion-audit.mjs';

const unavailable = chromiumUnavailable;

test('landing entrance captures use a live visible interval and exclude loops, offscreen and reduced motion', { skip: unavailable }, async t => {
  const browser = await launchChromium({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 640 }, reducedMotion: 'no-preference' });
  const frames = [];
  const audit = (reducedMotion = false) => runMotionAudit(page, { stage: 'prototype', reducedMotion,
    onEntrance: bytes => frames.push(bytes) });
  await page.setContent(`<style>
    @media (prefers-reduced-motion: no-preference) {
      h1, aside, footer {animation: arrive 640ms linear both}
      aside {animation-iteration-count: infinite}
      footer {position:fixed;top:1200px}
    }
    @keyframes arrive {from {transform: translateX(100px)}}
    </style><h1>Team gallery</h1><aside>Loop</aside><footer>Offscreen</footer>`);
  const { entrance } = await audit();
  assert.equal(entrance.status, 'captured');
  assert.ok(entrance.first <= entrance.ms && entrance.ms <= entrance.last);
  assert.equal(frames[0].toString('ascii', 1, 4), 'PNG');
  await page.locator('h1').evaluate(el => el.remove());
  await page.locator('footer').evaluate(el => el.getAnimations()[0]?.play());
  assert.deepEqual((await audit()).entrance, { status: 'unobserved' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal((await audit(true)).entrance, undefined);
  assert.equal(frames.length, 1);
});

test('motion audit distinguishes inactive radio and tab panels from stuck content', { skip: unavailable }, async t => {
  const browser = await launchChromium({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  await page.setContent(`<style>
    #one:not(:checked) ~ #first, #two:not(:checked) ~ #second {visibility:hidden}
  </style><main>
    <input id="one" type="radio" name="step" aria-controls="first" checked>
    <input id="two" type="radio" name="step" aria-controls="second">
    <section id="first"><h3>Plan</h3><p>Specifications</p></section>
    <section id="second"><h3>Build</h3><p>Changes</p></section>
    <div role="tablist">
      <button role="tab" aria-selected="true" aria-controls="visible">Tab A</button>
      <button role="tab" aria-selected="false" aria-controls="other">Tab B</button>
    </div>
    <div id="visible">Active tab</div><div id="other" style="opacity:0"><p>Inactive tab</p></div>
    <form><input type="radio" name="step" aria-controls="orphan"></form>
    <p id="orphan" style="visibility:hidden">No selection in this form</p>
    <p data-reveal style="opacity:0">Broken reveal</p>
  </main>`);
  const audit = () => page.evaluate(auditMotionSnapshot, { checkScrollReveal: true });
  for (const selector of ['#one', '#two']) {
    await page.locator(selector).check();
    const result = await audit();
    assert.equal(result.stuckOpacityCount, 2, JSON.stringify(result));
    assert.deepEqual(result.findings.map(item => item.element), ['p#orphan "No selection in this form"', 'p "Broken reveal"']);
  }
  await page.locator('#second p').evaluate(node => { node.style.opacity = '0'; });
  assert.equal((await audit()).stuckOpacityCount, 3);
  await page.locator('#second').evaluate(node => { node.style.visibility = 'hidden'; });
  assert.ok((await audit()).findings.some(item => item.element.startsWith('section#second')));
});

test('motion audit checks disclosure summaries and open content without flagging collapsed panels', { skip: unavailable }, async t => {
  const browser = await launchChromium({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  await page.setContent(`<main>
    <details name="steps"><summary>Start</summary><h3>Initial step</h3><p style="opacity:0">Missing detail</p></details>
    <details name="steps" open><summary>Finish</summary><p>Delivered</p></details>
    <details><summary><h3 style="opacity:0">Lost summary</h3></summary><p>Help</p></details>
  </main>`);
  const audit = () => page.evaluate(auditMotionSnapshot, { checkScrollReveal: true });
  assert.deepEqual((await audit()).findings.map(f => f.element), ['h3 "Lost summary"']);
  await page.locator('summary').first().click();
  const revealed = await audit();
  assert.equal(revealed.stuckOpacityCount, 2);
  assert.ok(revealed.findings.some(f => f.element.includes('Missing detail')));
  await page.locator('summary').nth(1).click();
  assert.equal((await audit()).stuckOpacityCount, 1);
});

test('runMotionAudit passes clean composited motion and reduced-motion parity', { skip: unavailable }, async () => {
  const browser = await launchChromium({ headless: true });
  try {
    const html = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>
        body { margin: 0; font: 16px/1.6 system-ui; color: #172739; background: #fff; }
        section { min-height: 700px; padding: 32px; }
        button { transition: background-color 120ms ease, transform 120ms ease; padding: 10px 18px; }
        @media (prefers-reduced-motion: no-preference) {
          h1 { animation: hero-in 180ms ease-out both; }
        }
        @keyframes hero-in { from { opacity: .35; translate: 0 10px; } }
      </style></head><body><main>
        <section><h1>Accessible motion workbench</h1><button data-primary-action>Start</button></section>
        <section><h2>Second chapter</h2><p>Always visible after scrolling.</p></section>
      </main></body></html>`;

    for (const reducedMotion of [false, true]) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: reducedMotion ? 'reduce' : 'no-preference',
      });
      try {
        const page = await context.newPage();
        await page.setContent(html, { waitUntil: 'domcontentloaded' });
        const result = await runMotionAudit(page, { reducedMotion, settleMs: 260, scrollSteps: 2 });
        assert.equal(result.errors, 0, JSON.stringify(result));
        assert.equal(result.warnings, 0, JSON.stringify(result));
        assert.equal(result.stuckOpacityCount, 0);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
});

test('runMotionAudit flags layout animation, transition-all, stuck scroll-reveal and reduced-motion leaks', {
  skip: unavailable,
}, async () => {
  const browser = await launchChromium({ headless: true });
  try {
    const badHtml = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>
        body { margin: 0; font: 16px/1.6 system-ui; color: #172739; background: #fff; }
        section { min-height: 720px; padding: 32px; }
        .pulse-box { width: 120px; height: 40px; background: #164DB0; animation: bad-layout 600ms linear infinite; }
        @keyframes bad-layout { from { width: 120px; } to { width: 220px; } }
        button { transition: all 180ms ease; padding: 10px 18px; }
        .stuck { opacity: 0; }
      </style></head><body><main>
        <section><h1>Broken motion demo</h1><button data-primary-action>Continue</button><div class="pulse-box"></div></section>
        <section><h2 class="stuck">Invisible chapter</h2><p data-reveal style="visibility:hidden">Never revealed on scroll.</p></section>
      </main></body></html>`;

    const normalCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      reducedMotion: 'no-preference',
    });
    try {
      const page = await normalCtx.newPage();
      await page.setContent(badHtml, { waitUntil: 'domcontentloaded' });
      const normal = await runMotionAudit(page, { reducedMotion: false, settleMs: 120, scrollSteps: 2 });
      const codes = new Set(normal.findings.map((f) => f.code));
      assert.equal(normal.findings.find(f => f.code === 'layout-animation')?.severity, 'error');
      await page.setContent(badHtml, { waitUntil: 'domcontentloaded' });
      const prototype = await runMotionAudit(page, { stage: 'prototype', settleMs: 120, scrollSteps: 2 });
      assert.equal(prototype.findings.find(f => f.code === 'layout-animation')?.severity, 'warning');
      assert.ok(prototype.findings.some(f => f.code === 'stuck-scroll-reveal' && f.severity === 'error'));
      assert.ok(codes.has('transition-all'), JSON.stringify(normal));
      assert.ok(normal.findings.some(f => f.code === 'stuck-scroll-reveal' && f.detail.includes('visibility=hidden')), JSON.stringify(normal));
      assert.ok(normal.errors >= 2);
      assert.ok(normal.warnings >= 1);
    } finally {
      await normalCtx.close();
    }

    const reducedCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      reducedMotion: 'reduce',
    });
    try {
      const page = await reducedCtx.newPage();
      await page.setContent(badHtml, { waitUntil: 'domcontentloaded' });
      const reduced = await runMotionAudit(page, { reducedMotion: true, settleMs: 80, scrollSteps: 2 });
      const codes = new Set(reduced.findings.map((f) => f.code));
      assert.ok(codes.has('reduced-motion-active-animation'), JSON.stringify(reduced));
      assert.ok(reduced.errors >= 1);
    } finally {
      await reducedCtx.close();
    }
  } finally {
    await browser.close();
  }
});
