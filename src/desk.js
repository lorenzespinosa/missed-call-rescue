'use strict';

// The engine is the single source of decisions in both modes. Manual review
// inherits only the starting conditions and first call, never a queued action.
function createDesk(engine, script) {
  let events = [];
  let mode = 'replay';
  let result = engine.run(events);
  function commit(inputs) {
    events = inputs;
    result = engine.run(events);
  }
  return {
    get mode() { return mode; },
    get result() { return result; },
    get done() { return mode === 'replay' && events.length === script.length; },
    get loss() { return events.includes('lose_receipt'); },
    reset() {
      mode = 'replay';
      commit([]);
    },
    step() {
      if (mode === 'replay' && !this.done) commit(script.slice(0, events.length + 1));
    },
    manual() {
      mode = 'manual';
      commit(script.slice(0, script.indexOf('call') + 1));
    },
    get writable() {
      return mode === 'manual' && ['approved', 'awaiting_review'].includes(result.state);
    },
    edit(text) {
      if (!this.writable || text === result.draft) return;
      // Continuous typing is one revision until an intervening decision.
      const base = events.at(-1)?.type === 'edit' ? events.slice(0, -1) : events;
      commit([...base, {type: 'edit', text}]);
    },
    can(action) {
      if (mode !== 'manual') return false;
      switch (action) {
        case 'retry_save': return result.state === 'save_failed';
        case 'open': return result.state === 'closed';
        case 'approve': return result.state === 'awaiting_review' && !!result.draft.trim();
        case 'dispatch': return result.state === 'approved';
        case 'lose_receipt': return this.writable && !this.loss;
        case 'decline': return this.writable;
        case 'stop': case 'booked': return this.writable || result.state === 'closed';
        default: return false;
      }
    },
    act(action) {
      if (this.can(action)) commit([...events, action]);
    }
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = createDesk;
else mountDesk();

function mountDesk() {
  const el = id => document.getElementById(id);
  const main = document.querySelector('main');
  const text = (id, value) => { el(id).textContent = value; };
  const show = (id, visible) => { el(id).hidden = !visible; };
  const cases = JSON.parse(el('cases').textContent);
  // These are questions about the inputs, not predictions or engine results.
  const briefs = {
    1: ['One approval', 'Does approving a draft count as a text attempt?'],
    2: ['No booking', 'The phone reports one call twice. What happens when the queue also runs twice?'],
    3: ['No approval', 'Can the queue use a draft that nobody has approved?'],
    4: ['Declined draft', 'What happens to the callback task if the reviewer declines the text?'],
    5: ['Unknown permission', 'Can the desk prepare a text without a record of permission?'],
    6: ['Opt-out', 'The caller replies STOP after approval. Which instruction takes priority?'],
    7: ['Booking', 'The phone reports E1 twice. Should the desk still text if the caller books after approval?'],
    8: ['Staff reply', 'A staff member replies before dispatch. Who owns the follow-up?'],
    9: ['Edited text', 'If a reviewer edits an approved text, which revision can go out?'],
    10: ['Failed save', 'The first save stops before writing. How many tasks will the retry create?'],
    11: ['Lost receipt', 'What can the desk verify if the mock receipt never arrives?'],
    12: ['Overnight opt-out', 'The caller opts out overnight. What happens when the office opens?']
  };
  for (const {id} of cases) el('scenario').add(new Option(`${id} · ${briefs[id][0]}`, id));
  let scenario = cases[0];
  let desk = createDesk(Rescue, scenario.events);
  const template = Rescue.run(['call']).draft;
  const steps = Array.from(el('steps').children);
  const prompts = steps.map(step => step.textContent);
  let timer = null;
  let guided = true;
  const symbols = {
    next: 'M4 4v10h15m-5-5 5 5-5 5',
    check: 'M3 12l6 6L21 5',
    caution: 'M12 3 2 21h20L12 3Zm0 7v4m0 3v.25',
    closed: 'M5 5l14 14M5 19 19 5'
  };

  function decision(r, manual) {
    switch (r.state) {
      case 'idle': return ['No callback yet', r.timeline.at(-1)?.detail || briefs[scenario.id][1]];
      case 'awaiting_review':
        if (!r.draft.trim()) return ['Add text before approval.', 'The draft is empty. Enter a message or decline it.', 'caution'];
        return ['Waiting for approval.', r.revision > 1 ? 'Text changed. Approve the new version.' :
          manual ? 'Edit the text if needed, then approve or decline it.' : 'The front desk needs to review this draft.'];
      case 'approved': return [manual ? 'Ready for dispatch.' : 'Scripted approval recorded.',
        `Revision ${r.approved_revision} is queued. No text attempted yet.`];
      case 'booked': return ['Booked. No text needed.', r.revision
        ? 'The caller booked before dispatch. The desk cancelled the follow-up.'
        : 'The caller booked before the desk prepared a draft.', 'check'];
      case 'sent': return ['Mock receipt received.', `${r.receipt} records one attempt. It is not proof of delivery.`, 'check'];
      case 'declined': return ['Draft declined.', 'The callback task stays with the front desk. No text is queued.', 'closed'];
      case 'hold': return ['Check permission to text.', 'Ask staff to confirm permission before drafting a text.', 'caution'];
      case 'suppressed': return ['Caller opted out.', 'STOP is on record. Do not text this caller.', 'closed'];
      case 'handled': return ['Staff already replied.', r.next_action, 'check'];
      case 'closed': return ['The office is closed.', r.next_action];
      case 'save_failed': return ['Task not saved.', manual
        ? 'The save stopped before writing. Choose Retry save for E1.'
        : timer !== null ? 'The next step retries the save automatically.'
        : 'Choose Step or Resume to retry the save.', 'caution'];
      case 'delivery_unknown': return ['Delivery unknown.', 'Check with the provider before retrying.', 'caution'];
    }
  }

  function activity(r, manual) {
    show('empty', !r.timeline.length);
    text('guidance', 'Replay the case to trace each decision. New manual review starts over at the first call.');
    const entries = r.timeline.map(({title, detail, event}, i) => {
      const row = document.createElement('li');
      const number = document.createElement('span');
      number.className = 'seq';
      number.setAttribute('aria-hidden', 'true');
      number.textContent = String(i + 1).padStart(2, '0');
      const entry = document.createElement('div');
      const heading = document.createElement('strong');
      if (title === 'Duplicate call ignored') {
        title = 'Call reported again · same E1';
        detail = 'No second task.';
      } else if (title === 'Save failed before writing') {
        detail = r.save_attempts > 1 ? 'The first attempt wrote nothing.' : decision(r, manual)[1];
      } else if (title === 'Callback saved') {
        title = 'Task saved';
        detail = event === 'retry_save' ? `Save attempt ${r.save_attempts} for E1.` : 'E1 assigned to Front desk.';
      } else if (title === 'Mock message attempted') {
        title = 'Mock text attempted';
        if (r.receipt) detail = `Mock receipt received: ${r.receipt}. Delivery not verified.`;
      } else if (['approve', 'edit', 'decline'].includes(event)) {
        title += manual ? ' by you' : ' (scripted)';
      } else if (event === 'lose_receipt') {
        title = 'Missing receipt simulated';
        detail = 'This setting alone makes no attempt.';
      } else if (event === 'unknown_permission') {
        detail = 'Check with staff before drafting.';
      } else if (event === 'closed') {
        detail = 'New calls will wait for opening time.';
      }
      heading.textContent = title;
      const note = document.createElement('p');
      note.textContent = detail;
      entry.append(heading, note);
      row.append(number, entry);
      return row;
    });
    el('timeline').replaceChildren(...entries);
  }

  function transport(r, manual) {
    const running = timer !== null;
    const index = r.timeline.length;
    const label = scenario.id === 7 ? 'Replay booking case' : 'Replay case';
    const paused = !manual && index && !desk.done && !running;
    text('play-label', running ? 'Pause' : paused ? 'Resume' : manual ? 'Start a new replay' : label);
    el('play-icon').setAttribute('d', running ? 'M3 1h4v14H3zm7 0h4v14h-4z' : 'M3 1v14l12-7z');
    el('replay').classList.toggle('primary', !manual);
    show('manual', !manual);
    show('step', !manual && !desk.done);
    show('track', !manual);
    const progress = manual ? 'New manual review · Replay history cleared' : index ?
      `Step ${index} of ${scenario.events.length} · ${r.timeline.at(-1).title}` :
      `Scripted replay · ${scenario.events.length} steps`;
    text('progress', progress);
    el('track').replaceChildren(...scenario.events.map((_, i) => {
      const mark = document.createElement('span');
      mark.className = i + 1 === index ? 'current' : i < index ? 'past' : '';
      return mark;
    }));
  }

  function compose(r, manual) {
    const sample = !r.timeline.length;
    show('composition', sample || r.state === 'closed' && manual || ['approved','awaiting_review'].includes(r.state));
    show('sample-title', sample);
    show('sample', sample);
    text('sample', sample ? template : '');
    text('revision', r.revision ? `R${r.revision}` : '');
    el('revision').setAttribute('aria-label', `Revision ${r.revision}`);
    show('editor', r.draft !== null && ['approved', 'awaiting_review'].includes(r.state));
    const field = el('draft');
    field.readOnly = !desk.writable;
    if (field.value !== (r.draft ?? '')) field.value = r.draft ?? '';
    const blank = desk.writable && !field.value.trim();
    field.setAttribute('aria-invalid', String(blank));
    show('review', desk.writable);
    show('inject', desk.writable || desk.can('open'));
    for (const [id, action] of Object.entries(actions)) show(id, desk.can(action));
    show('loss', desk.writable && desk.loss);
    text('hint', blank ? 'Enter a message before approving.' : !manual ? 'Scripted replay. The text is read-only.' :
      r.state === 'approved' ? 'Editing clears approval. Dispatch checks this version, permission, opt-out, booking, staff replies and office hours.' :
      'Approval puts this version in the queue. It does not send it.');
    show('summary', !!r.save_attempts);
    text('saves', r.save_attempts > 1 ? `${r.save_attempts} save attempts` : '');
    const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
    text('counts', r.save_attempts ? `${count(r.saved_tasks, 'task')} · ${count(r.bookings, 'booking')} · ${count(r.mock_message_attempts, 'text')} attempted.` : '');
  }

  function explain(r) {
    switch (r.state) {
      case 'idle': return ['You missed a call.', 'A customer wants a repair quote. Your team gets a reminder to call back. If the customer books first, the follow-up text is cancelled.'];
      case 'awaiting_review': return r.timeline.length === 1
        ? ['One callback reminder.', '“Call back about the repair quote” appears on the front desk’s callback list.']
        : ['No duplicate task.', 'The phone reported the same call twice. The team sees just one reminder with a draft text.'];
      case 'approved': return ['Text approved.', `The front desk reads the text and taps “${el('approve').textContent}”. The system checks for a booking before sending.`];
      case 'booked': return ['Booked. No text needed.', 'The shop’s calendar sent a booking confirmation for this caller. The system cancelled the follow-up text.'];
      case 'sent': return ['One text attempted.', 'No booking confirmation came in for this caller. The system tried the text once and blocked a repeat. Delivery is not verified.'];
      default: return decision(r, false);
    }
  }

  function story(r) {
    const [headline, why] = explain(r);
    text('headline', headline);
    text('why', why);
    const booked = r.state === 'booked';
    const completed = [
      r.saved_tasks && 'Front desk callback list: repair quote',
      r.timeline.some(e => e.event === 'approve') && 'Staff reviewed and approved the draft',
      booked ? 'Online booking confirmed. Text cancelled.' : r.mock_message_attempts && 'No booking. One text attempted.'
    ];
    steps.forEach((step, i) => {
      step.textContent = completed[i] || prompts[i];
      step.classList.toggle('done', Boolean(completed[i]));
    });
    text('example', template);
    const caption = r.state === 'approved' ? 'Approved by the front desk' : 'Draft for the customer';
    text('caption', booked ? 'Cancelled before sending' : r.mock_message_attempts ? 'Simulated text' : caption);
    text('proof', desk.done ? el('counts').textContent : '');
    const next = booked ? 'What if they don’t book?' : 'What if they book first?';
    const playback = timer !== null ? 'Pause' : 'Resume';
    text('watch', desk.done ? next : r.timeline.length ? playback : 'See what happens');
    show('again', desk.done);
    text('announce', `${headline} ${why}`);
  }

  function render(announce = true) {
    const r = desk.result;
    const manual = desk.mode === 'manual';
    Object.assign(main.dataset, {state: r.state, mode: desk.mode, running: timer !== null,
      tasks: r.saved_tasks, attempts: r.mock_message_attempts});
    transport(r, manual);
    text('owner', r.owner);
    const [title, reason, symbol = 'next'] = decision(r, manual);
    text('status', title);
    text('reason', reason);
    el('symbol').setAttribute('d', symbols[symbol]);
    el('verdict').classList.toggle('warning', symbol === 'caution');
    compose(r, manual);
    activity(r, manual);
    if (guided) return story(r);
    if (announce) {
      const prefix = manual ? '' : `${el('progress').textContent}. `;
      text('announce', prefix + title + ' ' + reason);
    }
  }

  function pause() {
    clearTimeout(timer);
    timer = null;
  }
  function advance(auto) {
    pause();
    desk.step();
    // The guided view shows the outcome and its final duplicate check together.
    // The full desk still exposes every event separately.
    if (guided && ['booked', 'sent'].includes(desk.result.state) && scenario.events[desk.result.timeline.length] === 'dispatch') desk.step();
    if (auto && !desk.done) timer = setTimeout(() => advance(true), guided ? 4000 : 1350);
    const wasStep = document.activeElement === el('step');
    render();
    if (desk.done && wasStep) el('replay').focus();
  }
  function play() {
    if (timer !== null) {
      pause();
      render(false);
      text('announce', 'Replay paused.');
    } else {
      if (desk.mode === 'manual' || desk.done) desk.reset();
      advance(true);
    }
  }
  el('replay').onclick = play;
  el('step').onclick = () => advance(false);
  function reset() {
    pause();
    desk.reset();
    el('draft').value = '';
    el('draft').style.removeProperty('height');
    render();
  }
  function selectCase(id) {
    scenario = cases.find(c => c.id === id);
    el('scenario').value = String(id);
    desk = createDesk(Rescue, scenario.events);
    reset();
  }
  el('scenario').onchange = () => selectCase(Number(el('scenario').value));
  el('watch').onclick = () => {
    if (desk.done) selectCase(scenario.id === 7 ? 2 : 7);
    play();
  };
  el('again').onclick = () => {
    el('watch').focus();
    play();
  };
  function view(simple) {
    guided = simple;
    show('story', simple);
    show('explore', simple);
    show('desk', !simple);
  }
  el('explore').onclick = () => {
    pause();
    view(false);
    render();
    el('back').focus();
  };
  el('back').onclick = () => {
    view(true);
    selectCase(7);
    el('watch').focus();
  };
  el('reset').onclick = reset;
  el('manual').onclick = () => {
    pause();
    desk.manual();
    render(false);
    text('announce', 'New simulation from the first call. Replay history cleared. You control dispatch.');
    el('status').focus();
  };
  el('draft').oninput = e => {
    const before = desk.result;
    desk.edit(e.target.value);
    const after = desk.result;
    render(before.state !== after.state || before.revision !== after.revision || !before.draft.trim() !== !after.draft.trim());
  };
  const actions = {approve: 'approve', decline: 'decline', dispatch: 'dispatch', booked: 'booked',
    stop: 'stop', 'lose-receipt': 'lose_receipt', 'retry-save': 'retry_save', open: 'open'};
  for (const [id, action] of Object.entries(actions)) {
    el(id).onclick = () => {
      if (!desk.can(action)) return;
      desk.act(action);
      render(false);
      if (action === 'lose_receipt') {
        text('announce', el('loss').textContent);
        el('stop').focus();
      } else el('status').focus();
    };
  }
  view(true);
  render(false);
}
