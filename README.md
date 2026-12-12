# Missed Call Rescue

**[Try the interactive demo](https://lorenzespinosa.com/missed-call-rescue/)** · [Open the n8n workflow](workflows/missed-call-rescue.json) · [Read the handoff](docs/handoff.md)

A repair shop misses a call about a quote. The phone system reports it twice. The front desk approves a text, but the caller books online before it goes out. Should the shop still text them?

**No.** In the booking example you get one callback task, one booking and zero text attempts. The history shows why the approved message was cancelled.

This is a simulation with fictional events, one call ID per run and a fixed message template. It runs in your browser and works offline when downloaded. It never sends a text or connects to a customer account. Use fictional details only. A mock receipt is not proof of delivery. The hosted page shares only the light or dark theme with the portfolio. The downloaded page works without browser storage.

## Open the callback desk

Open the demo above or download `index.html` and open it in a browser. No sign-in is needed. Choose **Try it yourself**, read the text and select **Approve this draft**. Nothing has been sent. Pick **Caller booked** or **No booking** to simulate the calendar check. Switch endings to compare the same call without waiting for another replay.

Prefer to watch? Choose **Watch demo**. Follow the repair quote onto the front desk’s callback list, see staff approve the draft and watch a simulated booking confirmation for that caller cancel the queued text. You can pause at any point.

Choose **Explore all 12 scenarios** for the full callback desk. Use **Step** to inspect one event at a time or pick a case such as **Lost receipt**. **Back to the guided demo** starts over with the booking example.

**New manual review** starts a separate simulation from the first call in the selected case. It does not continue an earlier replay. Edit a fictional message, approve it, then add a booking before dispatch. Editing an approved message requires fresh approval. **Reset** clears the current run.

To rebuild the offline page run `node tools/build-desk.cjs`. For optional browser tests, make `playwright-core` available to Node, set `CHROME_PATH` to the Chrome executable if needed and run `node tools/check-desk.cjs`. The checker creates isolated browser contexts and writes screenshots and a manifest under `review/browser/`.

## Try three outcomes

With Node.js 22 or 24, run these from the unzipped folder. No dependency installation or API keys needed. The examples were checked on Node.js 24.

```sh
node tools/replay.cjs 7
node tools/replay.cjs 2
node tools/replay.cjs 11
```

| What changes | What the desk should see |
| --- | --- |
| 7 · The customer books | One task, no text. The booking cancels the queued follow-up. |
| 2 · Nobody books | The duplicate event and repeated queue check still produce just one mock attempt and one receipt. |
| 11 · The receipt is missing | One attempt. Check with the provider instead of blindly trying again. |

For the other cases run `node tools/replay.cjs`. The [fixtures](fixtures/scenarios.json) describe each input and expected result. The runner exits with 0 on success, 1 on a mismatch or 2 on an invalid selection. `node --test` runs the engine and workflow tests.

## How decisions work

1. Save one callback for E1. Another report for the same E1 is not a second job. Only a known failure before writing allows a save retry.
2. Prepare a template when eligible. The example assumes permission is recorded unless an event says otherwise. Unknown permission holds the task. A new draft version needs a new approval.
3. Approval queues a specific revision. A separate dispatch event checks the current facts, including staff replies, office hours, bookings and opt-outs. A stop request stays in effect when the office opens.
4. Record an attempt separately from the receipt. A late event cannot erase the fact that a text was attempted.

To inspect the decision trail, run:

```sh
node -e "const {run}=require('./src/engine.js'); console.table(run(['call','call','approve','booked','dispatch']).timeline)"
```

## Run the same cases in n8n

[The inactive workflow](workflows/missed-call-rescue.json) uses a manual trigger and three JavaScript Code nodes. The first supplies fictional inputs, the next runs the same [engine](src/engine.js), and the last compares outcomes to expectations. It throws if a checked field differs. The human-readable `operator_view` prompt is for review, not a machine assertion.

Import the JSON into a separate, disposable n8n instance that permits JavaScript Code nodes. Run manually and inspect **Check and report** for `passed`, `total` and individual results. Do not activate or connect it to production. Regenerate after changing source or cases with `node tools/workflow.cjs`.

For an isolated repeat check, `node tools/verify-n8n.cjs` requires a running local Docker engine at `/var/run/docker.sock` and an already cached `n8nio/n8n:2.48.5` image. It streams the matching workflow to a temporary container without a network or host mounts. Check the final report for 12 passes out of 12 and a successful execution. Do not publish raw container logs.

## What a real rollout needs

This example holds events in memory and processes them in order. It doesn't establish real-world delivery, legal compliance, concurrent event safety or commercial results. See the [operator handoff](docs/handoff.md) for the decisions a team needs to make before going live.

## License

The code and examples use the [MIT License](LICENSE). The embedded Latin fonts are [Bricolage Grotesque](fonts/bricolage-grotesque-OFL.txt) and [Hanken Grotesk](fonts/hanken-grotesk-OFL.txt), distributed under the SIL Open Font License 1.1. The unmodified WOFF2 files come from the respective Fontsource packages, version 5.3.1.
