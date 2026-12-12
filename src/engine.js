const Rescue = (() => {
  'use strict';

  const actions = {
    idle: 'Wait for a missed call.',
    approved: 'Process the queue to recheck eligibility.',
    sent: 'Keep the mock receipt. It is not proof of delivery.',
    declined: 'Draft closed. No follow-up queued.',
    hold: 'Check SMS permission with staff before drafting.',
    suppressed: 'STOP recorded. Do not text this caller.',
    booked: 'Caller booked. No follow-up needed.',
    handled: 'The front desk lead already replied. Leave follow-up with them.',
    closed: 'Wait until the office opens, then recheck the queue.',
    save_failed: 'Retry saving E1. No task was written.',
    delivery_unknown: 'Delivery unknown. Check the provider before any resend.',
    awaiting_review: 'Review the draft.'
  };

  const restrictions = {
    stop: 'STOP recorded', booked: 'Booking confirmed',
    staff_replied: 'The front desk lead replied', unknown_permission: 'SMS permission unknown'
  };

  function run(events) {
    if (!Array.isArray(events)) throw new TypeError('Expected an array of events.');
    const result = {
      state: 'idle', saved_tasks: 0, save_attempts: 0, mock_message_attempts: 0,
      receipt: null, draft: null, revision: 0, approved_revision: null,
      timeline: [], owner: 'Front desk'
    };

    const flags = new Set();
    let failSave = false;
    let loseReceipt = false;
    let open = true;
    let declined = false;

    // Recompute from the replayed facts, never from a cached decision at approval.
    // A later block can stop future contact but cannot erase a past attempt.
    function status() {
      if (!result.saved_tasks) return result.save_attempts ? 'save_failed' : 'idle';
      if (result.mock_message_attempts) return result.receipt ? 'sent' : 'delivery_unknown';
      if (flags.has('stop')) return 'suppressed';
      if (flags.has('booked')) return 'booked';
      if (flags.has('staff_replied')) return 'handled';
      if (flags.has('unknown_permission')) return 'hold';
      if (declined) return 'declined';
      if (!open) return 'closed';
      if (result.approved_revision === result.revision) return 'approved';
      return 'awaiting_review';
    }

    function nextAction() {
      if (result.mock_message_attempts && flags.size) {
        const evidence = result.receipt ? 'Keep the mock receipt.' : 'Delivery unknown. Check the provider.';
        return `${evidence} Do not resend.`;
      }
      const state = status();
      if (state === 'awaiting_review') {
        if (!result.draft.trim()) return 'Add text before approval.';
        if (result.revision > 1) return `Review revision ${result.revision} for fresh approval.`;
      }
      return actions[state];
    }

    function prepareDraft() {
      if (status() !== 'awaiting_review' || result.draft !== null) return;
      result.revision = 1;
      result.draft = 'Hi, sorry we missed your call about a repair quote. When would be a good time to call you back?';
    }

    function canRevise() {
      return result.draft !== null && !declined && !result.mock_message_attempts;
    }

    // One operator-visible entry per event, including skipped actions.
    for (const input of events) {
      const customEdit = input && typeof input === 'object' && !Array.isArray(input)
        && input.type === 'edit' && typeof input.text === 'string';
      if (typeof input !== 'string' && !customEdit) throw new TypeError('Invalid event or edit.');
      const event = customEdit ? 'edit' : input;
      const log = (title, detail) => result.timeline.push({ event, title, detail });
      switch (event) {
        case 'closed':
        case 'open':
          open = event === 'open';
          if (open) prepareDraft();
          log(open ? 'Office opened' : 'Office closed', nextAction());
          break;
        case 'fail_before_save':
          failSave = true;
          log('Save test configured', 'The next task write will stop before saving.');
          break;
        case 'retry_save':
        case 'call':
          if (event === 'retry_save' && status() !== 'save_failed') {
            log('Retry skipped', 'There is no failed task save to retry.');
            break;
          }
          if (event === 'call' && result.save_attempts) {
            log('Duplicate call ignored', `E1 already received. ${nextAction()}`);
            break;
          }
          result.save_attempts++;
          if (failSave) {
            failSave = false;
            log('Save failed before writing', actions.save_failed);
            break;
          }
          result.saved_tasks = 1;
          prepareDraft();
          log('Callback saved', `E1: ${nextAction()}`);
          break;
        case 'decline':
          if (!canRevise()) {
            log('Decline skipped', nextAction());
            break;
          }
          declined = true;
          result.approved_revision = null;
          log('Draft declined', actions.declined);
          break;
        case 'stop':
        case 'booked':
        case 'staff_replied':
        case 'unknown_permission': {
          flags.add(event);
          if (event === 'staff_replied') result.owner = 'The front desk lead';
          if (result.mock_message_attempts) {
            log(restrictions[event], `Recorded after the attempt. ${nextAction()}`);
            break;
          }
          const cancelled = canRevise();
          result.draft = null;
          result.approved_revision = null;
          const detail = event === 'booked' && cancelled
            ? 'Booking received before delivery. Follow-up cancelled.'
            : nextAction();
          log(restrictions[event], detail);
          break;
        }
        case 'edit':
          if (!canRevise()) {
            log('Edit skipped', nextAction());
            break;
          }
          result.draft = input === 'edit'
            ? 'Sorry we missed you! Would a morning or afternoon call about your quote work better?'
            : input.text;
          result.revision++;
          result.approved_revision = null;
          log('Draft changed', `Revision ${result.revision} needs fresh approval.`);
          break;
        case 'approve':
          if (status() !== 'awaiting_review' || !result.draft.trim()) {
            log('Approval skipped', nextAction());
            break;
          }
          result.approved_revision = result.revision;
          log('Draft approved', `Revision ${result.revision} is queued for final checks.`);
          break;
        case 'lose_receipt':
          loseReceipt = true;
          log('Mock receipt test', 'Simulation configured. This step makes no attempt.');
          break;
        case 'dispatch':
          if (status() !== 'approved') {
            log('Dispatch skipped', nextAction());
            break;
          }
          result.mock_message_attempts++;
          if (loseReceipt) {
            log('Mock message attempted', 'No receipt. Delivery unknown. Check before retrying.');
            break;
          }
          result.receipt = 'MOCK-E1';
          log('Mock message attempted', `Receipt ${result.receipt} returned. Delivery not verified.`);
          break;
        default:
          throw new TypeError('Unknown event.');
      }
    }
    result.bookings = Number(flags.has('booked'));
    result.state = status();
    result.next_action = nextAction();
    return result;
  }

  return { run };
})();

if (typeof module !== 'undefined' && module && module.exports) {
  module.exports = Rescue;
} else if (typeof globalThis !== 'undefined' && this === globalThis) {
  globalThis.Rescue = Rescue;
}