#!/usr/bin/env node
'use strict';
// Run with node tools/check-desk.cjs and playwright-core available to Node.
// CHROME_PATH overrides Chrome. --smoke checks the isolated launcher without opening the app.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const index = path.join(root, 'index.html');
const url = pathToFileURL(index).href;
const out = path.join(root, 'review', 'browser');
const fixtures = path.join(root, 'fixtures', 'scenarios.json');
const cases = JSON.parse(fs.readFileSync(fixtures, 'utf8')).cases;
const byId = id => cases.find(c => c.id === id);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const limit = 8000;
const marker = 'Fictional QA edit: Would tomorrow morning work for a callback?';
const report = { started: new Date().toISOString(), route: 'file:///…/index.html',
  checks: [], shots: [], failures: [], visualReview: 'Pending human review; PNGs are viewport captures.' };
const save = () => fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(report, null, 2) + '\n');
const problem = (where, err) => {
  const message = String(err.message || err).slice(0, 1500);
  report.failures.push({ where, message });
  console.error(`FAIL ${where}: ${message}`);
};

function readBuild(file) {
  if (!fs.existsSync(file)) throw Error('Missing index.html: build the standalone dashboard first. No UI checks ran.');
  return fs.readFileSync(file);
}

async function launch() {
  const { chromium } = require('playwright-core');
  // launch(), never launchPersistentContext or a connection to a running browser.
  return chromium.launch({ executablePath: chrome, headless: true, args: [
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--host-resolver-rules=MAP * ~NOTFOUND', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'
  ] });
}

async function isolated(browser, width, height, issue) {
  const phone = width < 960;
  const context = await browser.newContext({ viewport: { width, height }, screen: { width, height },
    isMobile: phone, hasTouch: phone, deviceScaleFactor: 1, reducedMotion: 'reduce',
    offline: true, serviceWorkers: 'block', acceptDownloads: false, permissions: [] });
  let permit = false;
  const page = await context.newPage();
  page.setDefaultTimeout(2500);
  context.on('page', popup => { issue('Unexpected popup'); popup.close().catch(() => {}); });
  context.on('weberror', e => issue(e.error()));
  context.on('console', msg => { if (msg.type() === 'error') issue(`Console: ${msg.text()}`); });
  page.on('crash', () => issue('Page crashed'));
  page.on('dialog', d => { issue(`Unexpected ${d.type()}`); d.dismiss().catch(() => {}); });
  page.on('download', d => { issue('Unexpected download'); d.cancel().catch(() => {}); });
  await context.routeWebSocket(/.*/, socket => { issue('Blocked WebSocket'); return socket.close(); });
  await context.route(/.*/, route => {
    const req = route.request();
    if (permit && req.url() === url && req.method() === 'GET' && req.isNavigationRequest()
        && req.frame() === page.mainFrame()) {
      permit = false;
      return route.continue();
    }
    // Don't put potentially sensitive query strings or payloads in the evidence.
    issue(`Blocked ${req.resourceType()} request (${new URL(req.url()).protocol})`);
    return route.abort('blockedbyclient');
  });
  async function open(reload = false) {
    permit = true;
    try {
      if (reload) await page.reload(); else await page.goto(url);
      assert(!permit && page.url() === url, 'Standalone index navigation was not intercepted');
    } finally { permit = false; }
    await page.evaluate(async () => {
      await document.fonts.ready;
      history.scrollRestoration = 'manual';
      scrollTo({ top: 0, behavior: 'instant' });
    });
    await page.locator('main[data-running]').waitFor();
  }
  return { context, page, open };
}

// Read only the operator surface, including accessible labels and native option text.
// Observe intermediate replay frames too, not the embedded fixture source or app globals.
function observe(hiddenTitle) {
  const trace = { frames: [], issues: [], start: null, elapsed: null, resetDuringReplay: false };
  const flag = reason => { if (!trace.issues.includes(reason)) trace.issues.push(reason); };
  document.addEventListener('click', event => {
    if (!event.isTrusted) return;
    if (event.target.closest('#replay')) trace.start = performance.now();
    if (event.target.closest('#reset')) trace.resetDuringReplay = document.querySelector('main')?.dataset.running === 'true';
  }, true);
  function sample() {
    const main = document.querySelector('main');
    if (!main) return;
    const { state, running, tasks, attempts } = main.dataset;
    const frame = `${state}:${tasks}:${attempts}:${running}`;
    if (trace.frames.at(-1) !== frame) trace.frames.push(frame);
    if (trace.start !== null && trace.elapsed === null && running === 'false' && state !== 'idle') {
      trace.elapsed = performance.now() - trace.start;
    }
    const retry = document.getElementById('retry-save');
    if (retry?.getClientRects().length && !retry.matches(':disabled,[aria-disabled=true]')) {
      if (state !== 'save_failed') flag('Retry save offered without a known failed save');
      else trace.retryOffered = true;
    }
    const surface = [document.title, document.body.innerText, ...Array.from(document.querySelectorAll(
      'option,[aria-label],[title],[alt],textarea,input'), e => [e.label, e.getAttribute('aria-label'),
        e.title, e.alt, e.value, e.placeholder].join(' '))].join('\n').replace(/[ \t]+/g, ' ');
    if (surface.toLowerCase().includes(hiddenTitle.toLowerCase()) || /\b(?:provider (?:has )?accepted|accepted by (?:the )?(?:mock )?provider)\b/i.test(surface)) {
      flag('Exposed the private lost-receipt fixture fact');
    }
    if (state === 'delivery_unknown') {
      if (/\bMOCK-E1\b|(?<!no )(?<!no mock )\breceipt (?:received|returned)\b|(?<!no )\b(?:message|text) (?:was |is )?(?:sent|delivered|accepted)\b|\b(?:successfully (?:sent|delivered)|delivery confirmed)\b/i.test(surface)) {
        flag('Claimed receipt or success for unknown delivery');
      }
      for (const el of document.querySelectorAll('button,a,[role=button],input[type=submit]')) {
        if (el.getClientRects().length && /\b(?:re-?send|(?:send|text) again|retry (?:text|message|delivery))\b/i.test(
          [el.innerText, el.getAttribute('aria-label'), el.value].join(' '))) flag('Resend offered for unknown delivery');
      }
    }
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) flag('Horizontal overflow');
  }
  sample();
  new MutationObserver(sample).observe(document.body, { subtree: true, attributes: true, characterData: true, childList: true });
  return trace;
}

async function measure(page) {
  return page.evaluate(async token => {
    const main = document.querySelector('main');
    const { state, tasks, attempts, mode, running } = main.dataset;
    const doc = document.documentElement;
    const clipped = [];
    for (const el of document.querySelectorAll('button,select,textarea,p,li,h1,h2,h3,[role=status]')) {
      const rect = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      if (rect.width <= 1 || !rect.height || css.visibility === 'hidden' || css.clipPath !== 'none') continue;
      if (rect.left < -1 || rect.right > doc.clientWidth + 1 ||
          (el.matches('p,li,h1,h2,h3,button') && el.clientWidth && el.scrollWidth > el.clientWidth + 1 &&
            ['hidden', 'clip'].includes(css.overflowX))) clipped.push(el.id || el.tagName);
    }
    const rows = Array.from(document.querySelectorAll('ol#timeline > li')).filter(e => e.getClientRects().length && e.innerText.trim());
    const visible = document.body.innerText;
    return { state, tasks, attempts, mode, running, rows: rows.length, width: doc.clientWidth,
      scrollWidth: Math.max(doc.scrollWidth, document.body.scrollWidth), scale: devicePixelRatio, clipped,
      marker: document.body.innerText.includes(token) || document.querySelector('#draft')?.value.includes(token) || false,
      receipt: /\bMOCK-E1\b/i.test(visible),
      receiptShown: /\bMOCK-E1\b|(?<!no )(?<!no mock )\breceipt (?:received|returned|saved|recorded)\b|(?<!not )\breceived (?:a |the )?(?:mock )?receipt\b/i.test(visible),
      providerCheck: /\bprovider\b/i.test(visible) && /\b(?:check|verify|confirm|trace|contact|review|consult)\b/i.test(visible),
      storage: { local: localStorage.length, session: sessionStorage.length,
        databases: (await indexedDB.databases()).length, caches: (await caches.keys()).length } };
  }, marker);
}

async function suite(browser, width, height, ids) {
  let row, trace, idleRows;
  const where = () => `${width} ${row?.name || 'context'}`;
  const { context, page, open } = await isolated(browser, width, height, error => problem(where(), error));
  const control = id => page.locator(`#${id}`);
  const press = id => width < 960 ? control(id).tap() : control(id).click();
  const available = async id => await control(id).isVisible() && await control(id).isEnabled();
  async function check(state, tasks = 1, attempts = 0, mode = 'manual') {
    const m = await measure(page);
    m.storage.cookies = (await context.cookies()).length;
    row.steps.push(m);
    assert(['manual', 'replay'].includes(m.mode), 'Invalid data-mode');
    assert.deepEqual([m.state, m.tasks, m.attempts, m.mode, m.running], [state, String(tasks), String(attempts), mode ?? m.mode, 'false']);
    assert(m.width === width && m.scale === 1 && m.scrollWidth <= width + 1 && !m.clipped.length,
      `Layout at ${width}: viewport ${m.width}, content ${m.scrollWidth}, clipped: ${m.clipped}`);
    assert(Object.values(m.storage).every(n => n === 0), `Persisted browser data: ${JSON.stringify(m.storage)}`);
    if (state === 'idle') {
      idleRows ??= m.rows;
      assert(!m.marker && !m.receipt && m.rows === idleRows, 'Old timeline, edit or receipt survived reset');
    } else {
      assert.equal(await page.locator('ol#timeline').count(), 1);
      assert(m.rows > 0, 'No visible activity');
    }
    if (state !== 'sent') assert(!m.receipt, 'Unexpected mock receipt');
    if (state === 'sent') assert(m.receiptShown, 'No visible mock receipt');
    if (state === 'delivery_unknown') assert(m.providerCheck && !m.receiptShown, 'Lost receipt must direct staff to check with the provider, not claim a receipt');
    return m;
  }
  const idle = () => check('idle', 0, 0, 'replay');
  async function shot(name, focus) {
    if (width === 320) return;
    if (focus) await control(focus).evaluate(e => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
    else await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    const file = `${width}x${height}-${name}.png`;
    const png = await page.screenshot({ path: path.join(out, file), scale: 'device', animations: 'disabled' });
    const pixels = [png.readUInt32BE(16), png.readUInt32BE(20)];
    assert.deepEqual(pixels, [width, height]);
    report.shots.push({ file, pixels, scale: 1, check: row.name, state: row.steps.at(-1).state, sha256: sha(png) });
  }
  async function test(name, run, guided = false) {
    row = { width, height, name, steps: [], passed: false };
    report.checks.push(row);
    const before = report.failures.length;
    trace = null;
    try {
      await open();
      trace = await page.evaluateHandle(observe, byId(11).scenario);
      await idle();
      if (!guided) await press('explore');
      await run();
    } catch (err) { problem(where(), err); }
    if (trace) {
      try {
        row.trace = await trace.jsonValue();
        for (const issue of row.trace.issues) problem(where(), issue);
        await trace.dispose();
      } catch (err) { problem(where(), err); }
    }
    row.passed = before === report.failures.length;
    save();
  }
  async function manual() {
    await press('manual');
    await check('awaiting_review');
    assert(await page.locator('textarea#draft').isEditable() && (await control('draft').inputValue()).trim(), 'Expected editable draft');
  }
  async function approve() { await press('approve'); await check('approved'); }
  async function blocked(state) {
    await check(state);
    if (await available('dispatch')) { await press('dispatch'); await check(state); }
  }
  async function reset() { await press('reset'); await check('idle', 0, 0, null); }
  try {
    await test('one clear start, then compare the same call without a booking', async () => {
      const first = await page.locator('body').innerText();
      assert.match(first, /missed a call/i);
      assert.match(first, /call back/i);
      assert.doesNotMatch(first, /E1|scripted|dispatch|manual review|reset/i);
      assert.equal(await page.locator('button.primary:visible').count(), 1);
      assert.equal(await available('scenario'), false);
      const start = await control('try').boundingBox();
      assert.equal(await page.locator('#steps li:visible').count(), 3, 'Show the workflow before asking for a click');
      assert.equal(await page.locator('a[href]:visible').count(), 0, 'No broken navigation in the offline file');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'theme-toggle');
      const theme = await control('theme-toggle').getAttribute('aria-pressed');
      await page.keyboard.press('Enter');
      assert.notEqual(await control('theme-toggle').getAttribute('aria-pressed'), theme);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'try');
      const visible = async id => {
        const box = await control(id).boundingBox();
        assert(box && box.y >= 0 && box.y + box.height <= height, `${id} not in view`);
      };
      await visible('watch');
      const steps = page.locator('#steps li');
      const opening = await steps.allInnerTexts();
      await visible('try');
      await press('try');
      const state = async (name, attempts) => {
        const m = await measure(page);
        assert.deepEqual([m.state, m.tasks, m.attempts, m.running], [name, '1', String(attempts), 'false']);
        assert.deepEqual(m.clipped, []);
        await visible('try');
        if (width >= 960) {
          const box = await control('try').boundingBox();
          assert(Math.abs(box.y - start.y) < 3, `Action moved by ${box.y - start.y}px in ${name}`);
        }
      };
      await state('awaiting_review', 0);
      assert.match(await control('why').innerText(), /callback list/i);
      assert.equal(await control('try').innerText(), 'Approve this draft');
      assert.match(await control('example').innerText(), /repair quote/);
      await press('try');
      await state('approved', 0);
      await press('other');
      await state('sent', 1);
      assert.match(await control('story').innerText(), /delivery.*not verified/i);
      await press('try');
      await state('booked', 0);
      assert.match(await control('why').innerText(), /booking confirmation.*caller/i);
      await press('try');
      await state('sent', 1);
      await press('again');
      await idle();
      assert.doesNotMatch(first, /callback list|Approve this draft|booking confirmation/i);
      if (width === 375) {
        await page.setViewportSize({ width: 667, height: 375 });
        await control('explore').press('Enter');
        await page.keyboard.press('Enter');
        assert(await control('try').evaluate(button => {
          const { top, bottom } = button.getBoundingClientRect();
          return document.activeElement === button && top >= 0 && bottom <= innerHeight;
        }), 'Returning from the desk must keep keyboard focus in view in landscape');
        await page.setViewportSize({ width, height });
      }
      await press('watch');
      await press('watch');
      assert.equal(await control('watch').innerText(), 'Resume');
      assert(await available('again'), 'A paused demo must have a way to start over');
      assert.match(await control('why').innerText(), /front desk.{1,3} callback list/i);
      assert.match(await steps.nth(0).innerText(), /repair quote/i);
      await visible('why');
      if (process.argv.includes('--first')) return;
      for (const [state, tries] of [['booked', 0], ['sent', 1]]) {
        await press('watch');
        await page.locator('main[data-state="approved"]').waitFor({timeout: 10000});
        assert.match(await control('why').innerText(), /front desk.*Approve this draft/i);
        assert.match(await control('caption').innerText(), /approved/i);
        assert.equal(await page.locator('#steps .done').count(), 2);
        await visible('why');
        await page.locator(`main[data-state="${state}"][data-running="false"]`).waitFor({timeout: limit});
        const m = await measure(page);
        assert.deepEqual([m.tasks, m.attempts, m.mode], ['1', String(tries), 'replay']);
        await visible('headline');
        await visible('watch');
        await visible('why');
        assert.match(await control('why').innerText(), tries ? /no booking confirmation/i : /booking confirmation.*caller/i);
        assert.equal(await page.locator('#steps .done').count(), 3);
        assert.match(await steps.nth(2).innerText(), tries ? /no booking/i : /cancelled/i);
        assert.match(await control('story').innerText(), tries ? /delivery.*not verified/i : /no text needed/i);
      }
      await press('explore');
      await check('sent', 1, 1, 'replay');
      await press('back');
      await idle();
      assert.deepEqual(await steps.allInnerTexts(), opening);
      assert(await available('watch'));
    }, true);
    if (process.argv.includes('--first')) return;
    await test('switching to the desk does not give the visitor credit for a scripted approval', async () => {
      await press('try');
      await press('explore');
      await press('step');
      await check('approved', 1, 0, 'replay');
      assert.match(await control('timeline').innerText(), /approved \(scripted\)/i);
      await press('back');
      await press('try');
      await press('try');
      await press('explore');
      await check('approved', 1, 0, 'replay');
      assert.match(await control('timeline').innerText(), /approved by you/i);
      assert.doesNotMatch(await control('status').innerText(), /scripted/i);
    }, true);
    await test('initial', async () => {
      const picker = page.locator('select#scenario');
      assert.equal(await picker.inputValue(), '7');
      assert(!await picker.locator('option').evaluateAll(opts => opts.some(o => /^\d/.test(o.label))), 'Use readable case names, not internal IDs');
      const values = await picker.locator('option').evaluateAll(opts => opts.map(o => Number(o.value)));
      assert.deepEqual(values.slice(0, 3), [7, 2, 11]);
      assert.deepEqual(values.sort((a,b) => a-b), cases.map(c => c.id).sort((a,b) => a-b));
      await shot('initial');
      row.tabOrder = [];
      const expected = [];
      for (const id of ['scenario', 'replay', 'reset', 'manual']) if (await available(id)) expected.push(id);
      for (let i = 0; i < 20; i++) {
        await page.keyboard.press('Tab');
        const id = await page.evaluate(() => document.activeElement.id);
        if (expected.includes(id)) row.tabOrder.push(id);
        if (row.tabOrder.length === expected.length) break;
      }
      assert.deepEqual(row.tabOrder, expected);
      await idle();
    });
    await test('fresh manual simulation after scripted opt-out', async () => {
      await control('scenario').selectOption('6');
      for (const _ of byId(6).events) await press('step');
      await check('suppressed', 1, 0, 'replay');
      assert.match(await control('manual').innerText(), /fresh|new/i);
      await manual();
      assert.match(await control('progress').innerText(), /replay.*(reset|cleared|not carried)/i);
      assert.match(await control('announce').textContent(), /replay.*(reset|cleared|not carried)/i);
    });
    await test('booking before drafting', async () => {
      await control('scenario').selectOption('12');
      await press('manual'); await check('closed');
      await press('booked'); await blocked('booked');
      assert.doesNotMatch(await control('reason').innerText(), /cancel/i);
    });
    await test('save guidance matches the mode', async () => {
      await control('scenario').selectOption('10');
      await press('step'); await press('step');
      await check('save_failed', 0, 0, 'replay');
      assert.match(await control('reason').innerText(), /step|resume/i);
      assert.match(await control('timeline').innerText(), /step|resume/i);
      await press('manual'); await check('save_failed', 0);
      assert(await available('retry-save'));
      await press('retry-save'); await check('awaiting_review');
    });
    if (process.argv.includes('--guidance')) return;
    for (const id of ids) await test(`replay ${id}`, async () => {
      const { expect } = byId(id);
      await control('scenario').selectOption(String(id));
      assert.equal(await control('scenario').inputValue(), String(id));
      await press('replay');
      await page.waitForFunction(() => {
        const d = document.querySelector('main')?.dataset;
        return d?.running === 'false' && d.state !== 'idle';
      }, null, { timeout: limit + 300 });
      await check(expect.state, expect.saved_tasks, expect.mock_message_attempts, 'replay');
      const { elapsed } = await trace.jsonValue();
      assert(elapsed !== null && elapsed <= limit, `Expected completion within ${limit} ms, observed ${elapsed}`);
      if (id === 7 || id === 11) await shot(id === 7 ? 'booking-finish' : 'lost-receipt');
      await reset();
    });
    await test('manual review, invalidate, reapprove, dispatch', async () => {
      await manual();
      await shot('manual-review', 'draft');
      await approve();
      await control('draft').fill(marker);
      await blocked('awaiting_review');
      assert.equal(await control('draft').inputValue(), marker);
      await approve();
      await press('dispatch');
      await check('sent', 1, 1);
      if (await available('dispatch')) { await press('dispatch'); await check('sent', 1, 1); }
      await reset();
    });
    for (const [id, state] of [['booked', 'booked'], ['stop', 'suppressed']]) {
      await test(`manual ${id} after approval`, async () => {
        await manual(); await approve(); await press(id); await blocked(state);
      });
    }
    await test('manual decline', async () => { await manual(); await press('decline'); await blocked('declined'); });
    await test('manual lost receipt if offered', async () => {
      await manual();
      const beforeApproval = await available('lose-receipt');
      if (beforeApproval) await press('lose-receipt');
      await approve();
      if (!beforeApproval) {
        if (!await available('lose-receipt')) { row.optional = 'Not offered; exercised in replay 11'; return; }
        await press('lose-receipt');
      }
      await check('approved');
      await press('dispatch');
      await check('delivery_unknown', 1, 1);
      if (await available('dispatch')) { await press('dispatch'); await check('delivery_unknown', 1, 1); }
      await reset();
    });
    await test('reload discards approved edit', async () => {
      await manual(); await control('draft').fill(marker); await approve();
      const origin = await page.evaluate(() => performance.timeOrigin);
      row.beforeReload = await trace.jsonValue();
      for (const issue of row.beforeReload.issues) problem(where(), issue);
      await trace.dispose(); trace = null;
      await open(true);
      assert.notEqual(await page.evaluate(() => performance.timeOrigin), origin);
      trace = await page.evaluateHandle(observe, byId(11).scenario);
      await press('explore');
      await idle(); await manual();
      assert.notEqual(await control('draft').inputValue(), marker);
    });
    if (width === 1280) await test('reset during active replay', async () => {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await press('replay');
      await page.locator('main[data-running="true"]').waitFor();
      await reset();
      const t = await trace.jsonValue();
      assert(t.resetDuringReplay, 'Reset click did not land during replay');
      // Allow all original timers to mature. A transient stale result also fails.
      await page.waitForTimeout(limit + 100);
      await idle();
      assert.deepEqual((await trace.jsonValue()).frames.slice(t.frames.length), [], 'Old replay resumed after reset');
    });
  } finally { await context.close(); }
}

async function main() {
  if (process.argv[2] === '--smoke') {
    // A regular file cannot contain index.html. Exercise the preflight without
    // moving, replacing, reading or waiting for a concurrently produced build.
    assert.throws(() => readBuild(path.join(__filename, 'index.html')), /Missing index\.html/);
    console.log('Missing index.html correctly rejected');
    const b = await launch();
    try {
      const { page, context } = await isolated(b, 375, 812, err => problem('smoke', err));
      assert.equal(page.url(), 'about:blank');
      assert.equal(await page.evaluate(() => navigator.onLine), false);
      assert.deepEqual(await context.cookies(), []);
      await context.close();
      assert.equal(report.failures.length, 0);
      console.log(`Chrome ${b.version()}: isolated offline context OK`);
    } finally { await b.close(); }
    assert(!b.isConnected());
    return;
  }
  const bytes = readBuild(index);
  const focused = process.argv.includes('--guidance');
  report.build = { sha256: sha(bytes), bytes: bytes.length, fixturesSha256: sha(fs.readFileSync(fixtures)), harnessSha256: sha(fs.readFileSync(__filename)) };
  fs.mkdirSync(out, { recursive: true });
  let browser;
  try {
    if (bytes.length > 120 * 1024) problem('build', 'Standalone file exceeds 120 KiB');
    const ids = cases.map(c => c.id);
    assert.deepEqual([...ids].sort((a,b) => a-b), Array.from({length:12}, (_,i) => i+1));
    browser = await launch();
    report.chrome = browser.version();
    for (const args of [[1280, 800, ids], [375, 812, ids], [320, 720, [7, 2, 11]]]) {
      try { await suite(browser, ...args); } catch (err) { problem(`${args[0]} suite`, err); }
    }
    assert.equal(report.shots.length, process.argv.includes('--first') ? 0 : focused ? 2 : 8, 'Incomplete screenshot set');
    assert.equal(sha(fs.readFileSync(index)), report.build.sha256, 'Build changed during acceptance');
  } catch (err) { problem('run', err); }
  finally {
    if (browser) await browser.close().catch(err => problem('close', err));
    report.finished = new Date().toISOString();
    report.passed = !report.failures.length;
    save();
  }
  console.log(`${report.passed ? 'PASS' : 'FAIL'} ${report.checks.filter(r => r.passed).length}/${report.checks.length} checks, ${report.shots.length} captures, ${report.failures.length} failures. review/browser/manifest.json`);
  if (!report.passed) process.exitCode = 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
