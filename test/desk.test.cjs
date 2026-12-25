'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const { cases } = require('../fixtures/scenarios.json');
const Rescue = require('../src/engine.js');

function desk(id) {
  const create = require('../src/desk.js');
  assert.equal(typeof create, 'function', 'missing desk controller');
  return create(Rescue, cases.find(c => c.id === id).events);
}

test('every step of the replay is exactly the engine prefix, with no future activity', () => {
  for (const c of cases) {
    const run = desk(c.id);
    assert.deepEqual(run.result, Rescue.run([]));
    for (const [index] of c.events.entries()) {
      run.step();
      assert.deepEqual(run.result, Rescue.run(c.events.slice(0, index + 1)));
      assert.equal(run.done, index + 1 === c.events.length);
    }
    run.step();
    for (const [key, value] of Object.entries(c.expect)) {
      if (key !== 'operator_view') assert.equal(run.result[key], value);
    }
  }
});

test('manual changes disarm dispatch immediately, with one revision per continuous edit', () => {
  const d = desk(7);
  d.manual();
  d.step();
  assert.deepEqual(d.result, Rescue.run(['call']));
  d.act('approve');
  assert.equal(d.result.state, 'approved');
  d.edit('');
  assert.equal(d.result.approved_revision, null);
  d.act('approve');
  d.act('dispatch');
  assert.equal(d.result.state, 'awaiting_review');
  d.edit('Please');
  d.edit('Please call back.');
  assert.equal(d.result.revision, 2);
  d.act('approve');
  assert.equal(d.result.approved_revision, 2);
  assert.equal(d.result.mock_message_attempts, 0);
  d.act('booked');
  d.act('dispatch');
  assert.equal(d.result.state, 'booked');
  d.reset();
  assert.deepEqual(d.result, Rescue.run([]));
});

test('manual save failure permits one retry; missing receipt, decline and STOP end follow-up', () => {
  const d = desk(10);
  d.manual();
  assert.equal(d.result.state, 'save_failed');
  d.act('retry_save');
  d.act('retry_save');
  assert.equal(d.result.timeline.length, 3);
  assert.equal(d.result.saved_tasks, 1);
  d.act('approve');
  d.act('lose_receipt');
  assert.equal(d.result.mock_message_attempts, 0);
  d.act('dispatch');
  d.act('dispatch');
  assert.equal(d.result.state, 'delivery_unknown');
  assert.equal(d.result.mock_message_attempts, 1);
  assert.equal(d.result.receipt, null);
  for (const event of ['stop', 'decline']) {
    const fresh = desk(2);
    fresh.manual();
    fresh.act('approve');
    fresh.act(event);
    fresh.act('dispatch');
    assert.deepEqual(fresh.result, Rescue.run(['call','approve',event]));
  }
});

test('one deterministic offline file embeds the engine verbatim and only the case inputs', () => {
  assert.ok(fs.existsSync(path.join(__dirname, '../tools/build-desk.cjs')), 'missing desk builder');
  const html = require('../tools/build-desk.cjs')();
  assert.equal(html, read('index.html'));
  assert.ok(Buffer.byteLength(html) <= 120 * 1024);
  assert.ok(html.includes(`<script>${read('src/engine.js')}</script>`));
  const data = JSON.parse(html.match(/<script type="application\/json" id="cases">(.*?)<\/script>/)[1]);
  assert.deepEqual(data.map(c => c.id).slice(0, 3), [7, 2, 11]);
  assert.deepEqual(data.sort((a, b) => a.id - b.id), cases.map(({id, events}) => ({id, events})));
  // The hosted page shares only the portfolio palette. Never persist demo data.
  const body = html.replace("localStorage.getItem('theme')", '').replace("localStorage.setItem('theme', root.dataset.theme)", '')
    .replace('<a href="https://github.com/lorenzespinosa/missed-call-rescue">', '')
    // Search and share tags: text for crawlers, a browser never loads them.
    .replace('<link rel="canonical" href="https://lorenzespinosa.com/missed-call-rescue/">', '')
    .replace('<meta property="og:url" content="https://lorenzespinosa.com/missed-call-rescue/">', '')
    .replace('<meta property="og:image" content="https://lorenzespinosa.com/og/home.jpg">', '')
    .replace(/<script type="application\/ld\+json">[^<]*<\/script>/, '');
  assert.doesNotMatch(body, /operator_view|accepted|expect\W|https?:|\bsrc=|@import|fetch\(|localStorage|sessionStorage|XMLHttpRequest/i);
  assert.match(html, /default-src 'none'/);
  for (const [, source] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new vm.Script(source);
});

test('brand fonts are embedded, licensed and usable without contacting a font host', () => {
  const html = read('index.html');
  assert.ok(html.includes('font-src data:'));
  assert.equal((html.match(/data:font\/woff2;base64,/g) || []).length, 3);
  for (const name of ['bricolage-grotesque-latin-700', 'hanken-grotesk-latin-400', 'hanken-grotesk-latin-600']) {
    const bytes = fs.readFileSync(path.join(__dirname, '../fonts', `${name}-normal.woff2`));
    assert.ok(html.includes(bytes.toString('base64')), name);
  }
  for (const face of ['Bricolage Grotesque', 'Hanken Grotesk']) {
    assert.ok(html.includes(`${face} Project Authors`));
  }
  assert.ok(html.includes('SIL OPEN FONT LICENSE'));
  assert.ok(html.includes('#c42c52'));
});

test('the standalone project has one page title, unique controls and a local theme', () => {
  const html = read('index.html');
  assert.equal((html.match(/<h1\b/g) || []).length, 1);
  const ids = Array.from(html.matchAll(/\sid="([^"]+)"/g), match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('theme-toggle'));
  assert.match(html, /href="\/projects\/"/);
  const [, next] = html.match(/<nav id="next"[^>]* hidden>([\s\S]*?)<\/nav>/);
  assert.match(next, /href="\/#contact"/);
  assert.match(next, /href="https:\/\/github\.com\/lorenzespinosa\/missed-call-rescue"/);
  assert.match(html, /prefers-color-scheme: dark/);
});
test('only the hosted theme switch uses the portfolio preference', () => {
  const html = read('index.html');
  const script = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), m => m[1]).at(-1);
  for (const [protocol, saved, expected] of [
    ['https:', 'dark', 'dark'], ['https:', 'other', 'light'], ['https:', null, 'light'],
    ['file:', 'dark', 'light'], ['https:', 'denied', 'light']
  ]) {
    const button = {setAttribute() {}};
    const root = {dataset: {}};
    const calls = [];
    let accesses = 0;
    vm.runInNewContext(script, {
      document: {documentElement: root, getElementById: () => button,
        querySelector: () => ({removeAttribute() {}}), querySelectorAll: () => []},
      location: {protocol}, matchMedia: () => ({matches: false}),
      get localStorage() {
        accesses++;
        if (saved === 'denied') throw Error('Storage disabled');
        return {
          getItem(key) { calls.push(['read', key]); return saved; },
          setItem(key, value) { calls.push(['write', key, value]); }
        };
      }
    });
    assert.equal(root.dataset.theme, expected);
    const next = expected === 'dark' ? 'light' : 'dark';
    button.onclick();
    assert.equal(root.dataset.theme, next);
    if (protocol === 'file:') assert.equal(accesses, 0);
    assert.deepEqual(calls, protocol === 'file:' || saved === 'denied' ? [] : [['read', 'theme'], ['write', 'theme', next]]);
  }
});
