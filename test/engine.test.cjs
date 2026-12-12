const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const scenarios = require('../fixtures/scenarios.json');
const enginePath = `${__dirname}/../src/engine.js`;
const Rescue = require(enginePath);

test('CommonJS exposes an empty, replayable E1 queue', () => {
  assert.equal(typeof Rescue?.run, 'function');
  const empty = Rescue.run([]);
  assert.equal(empty.state, 'idle');
  assert.deepEqual(empty.timeline, []);
  assert.equal(empty.saved_tasks, 0);
  assert.equal(empty.save_attempts, 0);
  assert.equal(empty.mock_message_attempts, 0);
  assert.equal(empty.receipt, null);
  assert.equal(empty.draft, null);
  assert.equal(empty.revision, 0);
  assert.equal(empty.approved_revision, null);
  assert.match(empty.next_action, /call/i);
});

const run = events => Rescue.run(events);
const approved = ['call', 'approve'];
const successful = [...approved, 'dispatch'];

test('one missed call saves a task and waits for explicit review', () => {
  const pending = run(['approve', 'dispatch', 'call', 'dispatch']);
  assert.equal(pending.state, 'awaiting_review');
  assert.equal(pending.saved_tasks, 1);
  assert.equal(pending.save_attempts, 1);
  assert.equal(pending.mock_message_attempts, 0);
  assert.equal(pending.approved_revision, null);
  assert.equal(pending.revision, 1);
  assert.match(pending.draft, /repair/i);
  assert.match(pending.draft, /quote/i);
  assert.match(pending.owner, /front desk/i);
  assert.match(pending.next_action, /review/i);
  assert.match(JSON.stringify(pending.timeline), /E1/);
});

test('approval queues the current revision; only dispatch yields a mock receipt', () => {
  const queued = run(approved);
  assert.equal(queued.state, 'approved');
  assert.equal(queued.approved_revision, queued.revision);
  assert.equal(queued.mock_message_attempts, 0);
  assert.equal(queued.receipt, null);
  const sent = run(successful);
  assert.equal(sent.state, 'sent');
  assert.equal(sent.mock_message_attempts, 1);
  assert.match(sent.receipt, /mock/i);
  assert.ok(sent.timeline.at(-1).detail.includes(sent.receipt));
  assert.match(sent.next_action, /not.*delivery/i);
});

test('replayed E1 and queue ticks never create extra tasks or attempts', () => {
  const repeated = run([...approved, 'call', 'dispatch', 'dispatch', 'call']);
  assert.equal(repeated.save_attempts, 1);
  assert.equal(repeated.saved_tasks, 1);
  assert.equal(repeated.mock_message_attempts, 1);
  assert.equal(repeated.receipt, run(successful).receipt);
  assert.match(repeated.timeline.at(-1).title, /duplicate/i);
});

test('edits need fresh approval, even if the reviewer restores the original text', () => {
  const draft = run(approved).draft;
  const edited = [...approved, 'edit', 'dispatch'];
  const pending = run(edited);
  assert.equal(pending.state, 'awaiting_review');
  assert.notEqual(pending.draft, draft);
  assert.equal(pending.approved_revision, null);
  assert.equal(pending.mock_message_attempts, 0);
  const restored = [...edited, 'approve', { type: 'edit', text: draft }, 'dispatch'];
  assert.equal(run(restored).mock_message_attempts, 0);
  const sent = run([...restored, 'approve', 'dispatch', 'edit']);
  assert.equal(sent.draft, draft);
  assert.equal(sent.revision, 3);
  assert.equal(sent.approved_revision, 3);
  assert.equal(sent.mock_message_attempts, 1);
});

test('decline closes the draft, including one already queued', () => {
  for (const prefix of [['call'], approved]) {
    const declined = run([...prefix, 'decline', 'edit', 'approve', 'call', 'dispatch']);
    assert.equal(declined.state, 'declined');
    assert.equal(declined.approved_revision, null);
    assert.equal(declined.mock_message_attempts, 0);
  }
});

const blockers = {
  unknown_permission: 'hold', stop: 'suppressed', booked: 'booked', staff_replied: 'handled'
};

test('contact restrictions apply before intake and supersede queued approval', () => {
  for (const [event, state] of Object.entries(blockers)) {
    for (const prefix of [[event, 'call'], [...approved, event]]) {
      const held = run([...prefix, 'edit', 'approve', 'dispatch']);
      assert.equal(held.state, state, event);
      assert.equal(held.saved_tasks, 1);
      assert.equal(held.approved_revision, null);
      assert.equal(held.draft, null);
      assert.equal(held.mock_message_attempts, 0);
    }
  }
  assert.match(run(['unknown_permission', 'call']).next_action, /permission/i);
  assert.match(JSON.stringify(run([...approved, 'booked']).timeline),
    /Booking received before delivery\. Follow-up cancelled\./);
  const staff = run(['call', 'staff_replied']);
  assert.notEqual(staff.owner, 'Front desk');
  assert.ok(staff.next_action.includes(staff.owner));
  assert.equal(run(['stop', 'call', 'booked', 'staff_replied']).state, 'suppressed');
});

test('office closure pauses dispatch, opening never bypasses review or STOP', () => {
  const paused = [...approved, 'closed', 'dispatch'];
  assert.equal(run(paused).mock_message_attempts, 0);
  assert.match(run(paused).next_action, /open/i);
  assert.equal(run([...paused, 'open']).mock_message_attempts, 0);
  assert.equal(run([...paused, 'open', 'dispatch']).state, 'sent');
  const overnight = ['closed', 'call', 'approve', 'dispatch'];
  assert.equal(run(overnight).approved_revision, null);
  assert.equal(run([...overnight, 'open', 'dispatch']).state, 'awaiting_review');
  assert.equal(run([...overnight, 'stop', 'open', 'dispatch']).state, 'suppressed');
});

test('an edit or decline during a closure cannot revive yesterday’s approval', () => {
  for (const event of ['edit', 'decline']) {
    const reopened = run([...approved, 'closed', event, 'open', 'dispatch']);
    assert.equal(reopened.mock_message_attempts, 0);
    assert.equal(reopened.approved_revision, null);
  }
});

const failed = ['fail_before_save', 'call'];

test('only an explicit retry can recover a failed write; approvals cannot cross it', () => {
  const prefix = [...failed, 'call', 'edit', 'approve', 'decline', 'dispatch'];
  const waiting = run(prefix);
  assert.equal(waiting.state, 'save_failed');
  assert.equal(waiting.save_attempts, 1);
  assert.equal(waiting.saved_tasks, 0);
  assert.equal(waiting.draft, null);
  assert.equal(waiting.mock_message_attempts, 0);
  const retried = run([...prefix, 'retry_save', 'retry_save', 'dispatch']);
  assert.equal(retried.save_attempts, 2);
  assert.equal(retried.saved_tasks, 1);
  assert.equal(retried.state, 'awaiting_review');
  assert.equal(run(['retry_save']).save_attempts, 0);
  assert.equal(run([...failed, 'fail_before_save', 'retry_save']).saved_tasks, 0);
  for (const [event, state] of Object.entries(blockers)) {
    const blocked = run([...failed, event, 'retry_save', 'approve', 'dispatch']);
    assert.equal(blocked.state, state);
    assert.equal(blocked.draft, null);
    assert.equal(blocked.mock_message_attempts, 0);
  }
});

const uncertain = ['lose_receipt', 'call', 'dispatch', 'approve', 'dispatch'];

test('missing receipt means one attempt, no claimed outcome, and no automatic retry', () => {
  const lost = run([...uncertain, 'dispatch', 'retry_save', 'approve', 'edit', 'dispatch']);
  assert.equal(lost.state, 'delivery_unknown');
  assert.equal(lost.receipt, null);
  assert.equal(lost.mock_message_attempts, 1);
  assert.match(lost.next_action, /check.*provider/i);
  assert.match(JSON.stringify(lost.timeline), /attempt/i);
  assert.doesNotMatch(JSON.stringify(lost), /accepted|delivered|rejected|not sent|send failed|MOCK-E1/i);
});

test('late updates record new facts without rewriting either attempted outcome', () => {
  for (const prefix of [successful, uncertain]) {
    const original = run(prefix);
    for (const event of Object.keys(blockers)) {
      const late = run([...prefix, event, 'decline', 'call', 'closed', 'open', 'dispatch']);
      for (const field of ['state', 'receipt', 'draft', 'revision', 'approved_revision', 'mock_message_attempts']) {
        assert.equal(late[field], original[field], `${event}: ${field}`);
      }
      assert.doesNotMatch(JSON.stringify(late.timeline.slice(prefix.length)), /cancelled|before delivery|not attempted/i);
      if (event === 'stop') assert.match(late.next_action, /do not (text|resend)/i);
    }
  }
});

test('clearing text invalidates approval and prevents blank attempts', () => {
  for (const text of ['', '   ']) {
    const cleared = [...approved, { type: 'edit', text }, 'approve', 'dispatch'];
    assert.equal(run(cleared).approved_revision, null);
    assert.equal(run(cleared).mock_message_attempts, 0);
    assert.match(run(cleared).next_action, /text/i);
    const revised = run([...cleared, { type: 'edit', text: 'When can we call?' }, 'approve', 'dispatch']);
    assert.equal(revised.state, 'sent');
    assert.equal(revised.draft, 'When can we call?');
  }
});

test('malformed input or unknown events fail closed rather than skipping a possible gate', () => {
  for (const invalid of [null, undefined, 'call', {}, [null], [42], ['typo'], ['STOP'],
    [{ type: 'approve' }], [{ type: 'edit' }], [{ type: 'edit', text: 7 }]]) {
    assert.throws(() => run(invalid), TypeError);
  }
  assert.throws(() => run([...approved, 'unrecognized', 'dispatch']), TypeError);
});

const source = fs.readFileSync(enginePath, 'utf8');
const asJSON = value => JSON.parse(JSON.stringify(value));

for (const scenario of scenarios.cases) {
  test(`fixture ${scenario.id}: ${scenario.scenario} across all three loaders`, () => {
    const { events, expect } = scenario;
    const result = run(Object.freeze(events));
    for (const key of ['state', 'saved_tasks', 'mock_message_attempts']) {
      assert.equal(result[key], expect[key], key);
    }
    assert.equal(result.save_attempts, events.includes('retry_save') ? 2 : 1);
    assert.equal(result.receipt !== null, expect.state === 'sent');
    assert.deepEqual(result, asJSON(result));

    // Execute the unmodified file as a classic script and as an isolated Code node body.
    const browser = vm.createContext({});
    vm.runInContext(source, browser);
    const code = vm.runInNewContext(`(function(events) { 'use strict';
      ${source}
      return Rescue.run(events);
    })`, { globalThis: undefined });
    assert.equal(typeof browser.Rescue?.run, 'function');
    for (let i = 0; i <= events.length; i++) {
      const prefix = events.slice(0, i);
      const replay = run(prefix);
      assert.deepEqual(replay.timeline, result.timeline.slice(0, i));
      assert.deepEqual(replay.timeline.map(row => row.event), prefix);
      for (const { title, detail } of replay.timeline) {
        assert.match(title, /./);
        assert.match(detail, /./);
      }
      assert.match(replay.next_action, /./);
      assert.deepEqual(asJSON(browser.Rescue.run(prefix)), replay);
      assert.deepEqual(asJSON(code(prefix)), replay);
    }
  });
}

test('a receipt test does not announce a result before an eligible attempt', () => {
  const pending = run([...approved, 'lose_receipt']);
  assert.equal(pending.state, 'approved');
  assert.equal(pending.receipt, null);
  assert.equal(pending.mock_message_attempts, 0);
  assert.doesNotMatch(pending.timeline.at(-1).detail, /no receipt|accepted|delivery unknown/i);
});

test('the queue points a reviewer to the exact changed revision', () => {
  const changed = run([...approved, 'edit', 'dispatch']);
  assert.match(changed.next_action, /approv/i);
  assert.ok(changed.next_action.includes(String(changed.revision)));
});

test('the first-minute booking replay counts one booking even if the notice repeats', () => {
  assert.equal(run(approved).bookings, 0);
  const booked = run(['call', 'call', 'approve', 'booked', 'booked', 'dispatch']);
  assert.equal(booked.bookings, 1);
  assert.equal(booked.saved_tasks, 1);
  assert.equal(booked.mock_message_attempts, 0);
});

test('a booking after decline does not cancel an already closed draft twice', () => {
  const closed = run(['call', 'decline', 'booked']);
  assert.equal(closed.bookings, 1);
  assert.doesNotMatch(closed.timeline.at(-1).detail, /cancelled/i);
});
