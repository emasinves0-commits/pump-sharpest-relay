// Entrypoint for "Sharpest Relay" — Pump.fun Paper Sprint:
// Sharpest 6h Trader Wins (agent-fun/replay/v2).
//
// The grader launches this file with `node /bot/main.ts`. The
// vendored shim in vendor/makefun-bot.ts owns the wire protocol:
// hello handshake, then each slot's batch of chain events goes to
// the callback below and whatever orders come out ship back.
// Every trading decision lives in strategy.ts; this file only
// wires the strategy instance to the shim. No Bun-only APIs and
// no node: imports beyond what the shim itself uses, so the same
// file runs under Node 22 and Bun identically. Deterministic:
// no clock, no environment, no randomness anywhere in the entry.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
