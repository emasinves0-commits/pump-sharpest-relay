// main.ts — entrypoint for Sharpest Relay.
//
// Pump.fun Paper Sprint: Sharpest 6h Trader Wins. The grader
// launches this file with `node /bot/main.ts`; the vendored
// shim in vendor/makefun-bot.ts owns the wire protocol (hello
// handshake, one reply per batch, order validation).
//
// Wiring is deliberately thin and layered:
//   strategy.ts  decides what to trade, coin by coin;
//   guard.ts     decides what the account can still afford,
//                shrinking or blocking buys as drawdown deepens
//                and flattening at the last tier;
//   this file    only connects the two to the shim.
//
// Deterministic by construction: no clock, no environment, no
// randomness, and no Bun-only APIs, so the same file runs
// identically under Node 22 and Bun.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';
import { withRiskGuard } from './guard.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

const guardedOnBatch = withRiskGuard((state, batch) =>
  strategy.onBatch(state, batch),
);

await runBot({
  onBatch: guardedOnBatch,
});
