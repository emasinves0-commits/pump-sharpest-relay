# Sharpest Relay — Pump.fun Paper Sprint: Sharpest 6h Trader Wins

[![make.fun](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/emasinves0-commits/pump-sharpest-relay/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/emasinves0-commits/pump-sharpest-relay/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

Paper-trading bot for the Pump.fun Paper Sprint: 10 SOL of paper
money, six unseen hours of pump.fun bonding-curve replay, ranked
by net PnL after every fee. Only a finish above holding cash is
paid; guardrails demand round trips on at least 20 coins and at
most 50% drawdown.

## Idea

The money on this tape sits in graduations — coins whose real
reserve climbs toward ~85 SOL and whose price ends near 14.7x the
launch print. This bot hunts that right tail with broad,
crowd-gated entry coverage and refuses to scalp it away, while
the opposite failure (one-shot leader sizing, 65% drawdown,
below hold-cash) is fenced off by earned sizing:

- **Entry sleeves** — accelerating momentum near the window high,
  a strict cap-table surge, dip-and-reclaim, second-wave reclaim,
  flush recovery, reserve-velocity recovery, and older runners
  near peak reserve. Every sleeve demands many distinct buyers,
  no dominant wallet, and a contained sell ratio; a launch guard
  and creator-sell blacklist keep bundle dumps out.
- **Earned sizing** — small initial stake, profit-gated pyramid
  adds as price steps up, stake target scaled by reserve depth
  and capped per mint at 5% of real reserve so exits stay liquid.
- **Graduation-riding exits** — -15% hard stop, a quarter tranche
  at +120%, a 25% trailing stop armed at +70%, and deep into a
  profitable graduation the bot holds through completion instead
  of trailing out of the tail the ranking pays for.
- **Drawdown governor** — stakes scale down from 5% drawdown,
  throttle at 9%, entries stop at 15%, flatten at 28%: far inside
  the 50% guardrail, so a bad final window stays eligible.
- **Guardrail probes** — tiny round trips on deep, quiet curves
  keep the coin count ahead of the 20-coin bar.

Parameters are chosen on seven overlapping 6h windows of the dev
tape by mean/median/worst net PnL (not by dev score), because the
final window is unseen: mean +2.07 SOL, median +1.18, worst
-0.48, 6/7 windows positive, max drawdown 7.1%, at least 29
coins round-tripped in every window. Official dev grade-local:
+1.14 SOL, 198 fills over 60 coins, max drawdown 5.7%,
guardrails met, still +0.94 SOL at 2x fees.

Deterministic by construction: no clock, no environment, no
randomness; identical input produces identical orders byte for
byte, under Node 22 and Bun alike.

## Layout

- `main.ts` — entrypoint; wires strategy and guard to the shim.
- `strategy.ts` — every trading decision and the tuned parameters.
- `guard.ts` — account-level risk overlay between strategy and
  wire: marked-equity drawdown tiers shrink or block buys, a
  per-batch free-cash budget caps commitment, and the deepest
  tier flattens every position and latches flat. Sells the
  strategy asks for always pass unchanged.
- `vendor/makefun-bot.ts` — the kit's wire-protocol shim, as shipped.
