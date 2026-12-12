'use strict';
const {readFileSync, writeFileSync} = require('node:fs');
const {resolve} = require('node:path');
const root = resolve(__dirname, '..');
const read = name => readFileSync(resolve(root, name), 'utf8');

function offlineFonts() {
  const faces = ['Bricolage Grotesque', 'Hanken Grotesk'];
  const css = [];
  // The fonts have separate copyright notices but share the same OFL text.
  let license;
  for (const family of faces) {
    const file = family.toLowerCase().replace(' ', '-');
    // Keep both notices in downloaded copies. The references are plain text.
    const notice = read(`fonts/${file}-OFL.txt`).replace(/https?:\/\//g, '');
    const marker = notice.indexOf('This Font Software is licensed');
    if (marker < 1 || (license && license !== notice.slice(marker))) throw Error('Check font licenses');
    license = notice.slice(marker);
    css.push(`/* ${notice.slice(0, marker).trim()} */`);
    for (const weight of family === faces[0] ? [700] : [400, 600]) {
      const bytes = readFileSync(resolve(root, `fonts/${file}-latin-${weight}-normal.woff2`));
      css.push(`@font-face{font-family:'${family}';font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${bytes.toString('base64')}) format('woff2')}`);
    }
  }
  return [...css, `/* ${license} */`].join('\n');
}

function build() {
  const {cases} = JSON.parse(read('fixtures/scenarios.json'));
  const first = [7, 2, 11];
  const order = [...first, ...cases.map(c => c.id).filter(id => !first.includes(id))];
  const inputs = order.map(id => ({id, events: cases.find(c => c.id === id).events}));
  const parts = {
    css: `${read('src/desk.css').replace(/\s*([{};,])\s*/g, '$1').replace(/:\s+/g, ':').replace(/;}/g, '}')}\n${offlineFonts()}`,
    engine: read('src/engine.js'), desk: read('src/desk.js'),
    cases: JSON.stringify(inputs).replace(/</g, '\\u003c')
  };
  if (/<\/script/i.test(parts.engine + parts.desk)) throw new Error('Unsafe inline script boundary');
  // Strip only line indentation in the template, before inserting the scripts and font notices.
  const html = read('src/desk.html').replace(/^ +/gm, '')
    .replace(/{{(css|engine|cases|desk)}}/g, (_, key) => parts[key]);
  if (Buffer.byteLength(html) > 120 * 1024) throw new Error('Desk exceeds 120 KiB');
  return html;
}
module.exports = build;
if (require.main === module) {
  const html = build();
  writeFileSync(resolve(root, 'index.html'), html);
  console.log(`Offline desk: index.html (${Buffer.byteLength(html)} bytes)`);
}
