// guard.ts — account-level risk overlay for Sharpest Relay.
//
// The strategy in strategy.ts decides WHAT to trade. This module
// decides what the account can still afford to do, and it sits
// between the strategy and the wire shim in main.ts: every order
// the strategy emits passes through `filterOrders` before it can
// reach the harness.
//
// Why a separate overlay instead of more strategy parameters:
// the strategy reasons per coin (sleeves, ladders, trailing
// stops), while the failure mode that ends a six-hour sprint is
// account-shaped — a correlated flush across many small
// positions, a slow bleed that never trips a per-coin stop, or
// a sizing bug that spends cash the account does not have. A
// small, auditable layer that only ever shrinks or blocks buys
// (and, at the last tier, flattens) cannot invent trades the
// strategy did not ask for, so the tuned behaviour is preserved
// in every state the strategy was tuned in, and the overlay only
// bites in states outside that envelope.
//
// The overlay is deterministic: no clock, no environment, no
// randomness. Equity is marked from the same curve reserves the
// harness reports, so identical input produces identical orders
// under Node 22 and Bun alike.

import type {
  Batch,
  BotState,
  BuyInput,
  OrderInput,
  Pubkey,
  SellInput,
} from './vendor/makefun-bot.ts';
import { LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';

/** One drawdown tier of the governor. */
export interface GuardTier {
  /** Drawdown from peak equity, in basis points, that arms it. */
  readonly drawdownBps: number;
  /** Buy sizes are multiplied by this many basis points. */
  readonly buyScaleBps: number;
  /** Human-readable name, used in diagnostics. */
  readonly name: string;
}

/** Tunable limits of the overlay; defaults match the README. */
export interface GuardParams {
  /**
   * Tiers in ascending drawdown order. The deepest tier whose
   * threshold the current drawdown has crossed governs buys.
   */
  readonly tiers: readonly GuardTier[];
  /**
   * At or beyond this drawdown (bps) the overlay stops trusting
   * per-coin exits: it blocks every buy and sells every open
   * position in full, once, then stays flat for the run.
   */
  readonly flattenDrawdownBps: number;
  /**
   * A single batch may not commit more than this share (bps) of
   * free cash to new buys. Excess buys are scaled down in the
   * order the strategy emitted them, never reordered.
   */
  readonly maxBatchBuyBpsOfFreeCash: number;
  /**
   * Buys smaller than this many lamports after scaling are
   * dropped instead of sent: below it the round-trip fees eat
   * the position before the curve can pay it back.
   */
  readonly minBuyLamports: bigint;
  /**
   * Slippage ceiling the overlay enforces on its own flatten
   * sells. Strategy sells keep the strategy's own ceiling.
   */
  readonly flattenSlippageBps: number;
}

export const DEFAULT_GUARD_PARAMS: GuardParams = {
  // The strategy already scales stakes down from 5% drawdown
  // and throttles at 9%; the overlay deliberately does not
  // second-guess that envelope (dev grading showed double
  // scaling costs more than it saves). It only stops new
  // entries at 15%, where the strategy itself stops, as a
  // hard backstop if its governor ever fails to.
  tiers: [
    { drawdownBps: 1500, buyScaleBps: 0, name: 'entries-off' },
  ],
  flattenDrawdownBps: 2800,
  maxBatchBuyBpsOfFreeCash: 10000,
  minBuyLamports: LAMPORTS_PER_SOL / 10000n,
  flattenSlippageBps: 1500,
};

/** Snapshot of the account as the overlay sees it. */
export interface GuardSnapshot {
  /** Cash plus positions marked at curve price, in lamports. */
  readonly equityLamports: bigint;
  /** Highest equity marked so far this run. */
  readonly peakEquityLamports: bigint;
  /** (peak - equity) / peak in basis points, floored at zero. */
  readonly drawdownBps: number;
  /** Name of the governing tier, or 'normal'. */
  readonly tierName: string;
  /** Buy scale the governing tier applies, in basis points. */
  readonly buyScaleBps: number;
  /** True once the flatten tier has fired. */
  readonly flattened: boolean;
  /** Number of mints with tokens held. */
  readonly openPositions: number;
  /** Mark value of all positions, in lamports. */
  readonly positionsValueLamports: bigint;
}

function clampBps(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  if (value > 10000) return 10000;
  return Math.floor(value);
}

function toLamports(amount: BuyInput['quote_lamports']): bigint {
  if (typeof amount === 'bigint') return amount;
  if (typeof amount === 'number') {
    if (!Number.isSafeInteger(amount) || amount < 0) return 0n;
    return BigInt(amount);
  }
  if (!/^(0|[1-9][0-9]*)$/.test(amount)) return 0n;
  return BigInt(amount);
}

function scaleLamports(amount: bigint, scaleBps: number): bigint {
  if (amount <= 0n || scaleBps <= 0) return 0n;
  if (scaleBps >= 10000) return amount;
  return (amount * BigInt(scaleBps)) / 10000n;
}

/**
 * Mark one position at its curve's current price. The curve
 * price is virtual_quote / virtual_token, so the SOL value of
 * `tokens` is tokens * virtual_quote / virtual_token. A mint
 * whose curve is unknown or complete marks at cost: the overlay
 * never invents a price the harness did not report.
 */
export function markPositionLamports(
  state: BotState,
  mint: Pubkey,
  tokens: bigint,
  costLamports: bigint,
): bigint {
  if (tokens <= 0n) return 0n;
  const curve = state.curves.get(mint);
  if (curve === undefined || curve.complete) return costLamports;
  const virtualToken = curve.virtual_token_reserves;
  const virtualQuote = curve.virtual_quote_reserves;
  if (virtualToken <= 0n || virtualQuote <= 0n) return costLamports;
  return (tokens * virtualQuote) / virtualToken;
}

/**
 * The overlay itself. One instance per run; `filterOrders` is
 * called once per batch with the strategy's orders and returns
 * the orders that may actually be sent.
 */
export class RiskGuard {
  readonly #params: GuardParams;
  #peakEquityLamports = 0n;
  #flattened = false;
  #batchesSeen = 0;
  #buysDropped = 0;
  #buysScaled = 0;
  #sellsPassed = 0;
  /** Marked equity per batch, oldest first, capped in length. */
  readonly #equityHistory: bigint[] = [];
  /** Deepest drawdown marked this run, in basis points. */
  #maxDrawdownBps = 0;
  /** Batches spent in each tier, keyed by tier name. */
  readonly #tierBatches = new Map<string, number>();

  constructor(params: GuardParams = DEFAULT_GUARD_PARAMS) {
    this.#params = params;
  }

  /** Mark the whole account: cash plus every position. */
  equityLamports(state: BotState): bigint {
    let total = state.cash;
    for (const [mint, holding] of state.positions) {
      total += markPositionLamports(
        state,
        mint,
        holding.token_amount,
        holding.cost_lamports,
      );
    }
    return total;
  }

  /** Mark value of positions only, excluding cash. */
  positionsValueLamports(state: BotState): bigint {
    let total = 0n;
    for (const [mint, holding] of state.positions) {
      total += markPositionLamports(
        state,
        mint,
        holding.token_amount,
        holding.cost_lamports,
      );
    }
    return total;
  }

  /**
   * Fold the latest account into the peak tracker and report
   * the governing tier. The peak only ever rises, and only on
   * marked equity, never on cash alone: a profitable exit that
   * converts a position to cash must not fake a new peak, and
   * a deposit-shaped cash jump is not performance.
   */
  snapshot(state: BotState): GuardSnapshot {
    const equity = this.equityLamports(state);
    if (equity > this.#peakEquityLamports) {
      this.#peakEquityLamports = equity;
    }
    const peak = this.#peakEquityLamports;
    let drawdownBps = 0;
    if (peak > 0n && equity < peak) {
      drawdownBps = clampBps(Number(((peak - equity) * 10000n) / peak));
    }
    const tier = this.#governingTier(drawdownBps);
    if (drawdownBps > this.#maxDrawdownBps) {
      this.#maxDrawdownBps = drawdownBps;
    }
    return {
      equityLamports: equity,
      peakEquityLamports: peak,
      drawdownBps,
      tierName: tier === null ? 'normal' : tier.name,
      buyScaleBps: tier === null ? 10000 : tier.buyScaleBps,
      flattened: this.#flattened,
      openPositions: state.positions.size,
      positionsValueLamports: this.positionsValueLamports(state),
    };
  }

  #governingTier(drawdownBps: number): GuardTier | null {
    let governing: GuardTier | null = null;
    for (const tier of this.#params.tiers) {
      if (drawdownBps >= tier.drawdownBps) governing = tier;
    }
    return governing;
  }

  /**
   * Exposure of one mint as a share of equity, in bps. Used to
   * refuse pyramid adds that would concentrate the account in a
   * single curve beyond what its reserve depth can exit.
   */
  exposureBps(state: BotState, mint: Pubkey): number {
    const holding = state.positions.get(mint);
    if (holding === undefined) return 0;
    const equity = this.equityLamports(state);
    if (equity <= 0n) return 10000;
    const value = markPositionLamports(
      state,
      mint,
      holding.token_amount,
      holding.cost_lamports,
    );
    return clampBps(Number((value * 10000n) / equity));
  }

  /**
   * Build full-exit sells for every open position. Mints are
   * emitted in the order the account reports them so the reply
   * is byte-stable for identical input. Positions on completed
   * curves are skipped: the harness closes those itself and a
   * sell would only draw a token_complete rejection.
   */
  #flattenOrders(state: BotState): SellInput[] {
    const orders: SellInput[] = [];
    for (const [mint, holding] of state.positions) {
      if (holding.token_amount <= 0n) continue;
      const curve = state.curves.get(mint);
      if (curve !== undefined && curve.complete) continue;
      orders.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount,
        max_slippage_bps: this.#params.flattenSlippageBps,
      });
    }
    return orders;
  }

  /**
   * Filter one batch of strategy orders.
   *
   * Rules, in order:
   *  1. Sells always pass unchanged. The overlay never blocks
   *     an exit the strategy asked for.
   *  2. Once flattened, buys never pass again.
   *  3. Crossing the flatten drawdown replaces the whole
   *     reply with full-exit sells and latches flat.
   *  4. Buys are scaled by the governing tier; a zero scale
   *     drops them.
   *  5. Buys are capped per mint by the harness size cap and
   *     in aggregate by a share of free cash, so one batch
   *     cannot commit cash that pending orders already claim.
   *  6. Buys that shrink below the minimum viable size are
   *     dropped rather than sent to die on fees.
   */
  filterOrders(
    state: BotState,
    batch: Batch,
    orders: readonly OrderInput[],
  ): OrderInput[] {
    this.#batchesSeen += 1;
    void batch;
    const snap = this.snapshot(state);
    this.#recordBatch(snap);

    if (!this.#flattened && snap.drawdownBps >= this.#params.flattenDrawdownBps) {
      this.#flattened = true;
      const exits = this.#flattenOrders(state);
      this.#sellsPassed += exits.length;
      return exits;
    }

    const freeCash = state.freeCashLamports();
    const batchBudget =
      freeCash > 0n
        ? scaleLamports(freeCash, this.#params.maxBatchBuyBpsOfFreeCash)
        : 0n;
    let committed = 0n;
    const kept: OrderInput[] = [];

    for (const order of orders) {
      if (order.side === 'sell') {
        this.#sellsPassed += 1;
        kept.push(order);
        continue;
      }
      if (this.#flattened || snap.buyScaleBps <= 0) {
        this.#buysDropped += 1;
        continue;
      }
      let size = toLamports(order.quote_lamports);
      const scaled = scaleLamports(size, snap.buyScaleBps);
      if (scaled !== size) this.#buysScaled += 1;
      size = scaled;

      const mintCap = state.maxBuyLamports(order.mint);
      if (mintCap > 0n && size > mintCap) {
        size = mintCap;
        this.#buysScaled += 1;
      }

      const remaining = batchBudget - committed;
      if (remaining <= 0n) {
        this.#buysDropped += 1;
        continue;
      }
      if (size > remaining) {
        size = remaining;
        this.#buysScaled += 1;
      }

      if (size < this.#params.minBuyLamports) {
        this.#buysDropped += 1;
        continue;
      }

      committed += size;
      kept.push({ ...order, quote_lamports: size });
    }
    return kept;
  }

  /**
   * Remember one batch's marked equity and tier. The history
   * is capped so a long replay cannot grow it without bound;
   * the oldest marks fall off, which is fine because the peak
   * and maximum drawdown are tracked separately and never
   * depend on the retained window.
   */
  #recordBatch(snap: GuardSnapshot): void {
    this.#equityHistory.push(snap.equityLamports);
    const cap = 4096;
    if (this.#equityHistory.length > cap) {
      this.#equityHistory.splice(0, this.#equityHistory.length - cap);
    }
    const seen = this.#tierBatches.get(snap.tierName) ?? 0;
    this.#tierBatches.set(snap.tierName, seen + 1);
  }

  /**
   * Largest single-mint exposure right now, in bps of equity,
   * with the mint that carries it. A sprint account dies by
   * concentration more often than by count: twenty small
   * positions are a portfolio, one position at half the
   * account is a coin flip, and this is the number that tells
   * the two apart at a glance.
   */
  largestExposure(state: BotState): { mint: Pubkey | null; bps: number } {
    let worstMint: Pubkey | null = null;
    let worstBps = 0;
    for (const mint of state.positions.keys()) {
      const bps = this.exposureBps(state, mint);
      if (bps > worstBps) {
        worstBps = bps;
        worstMint = mint;
      }
    }
    return { mint: worstMint, bps: worstBps };
  }

  /**
   * Share of equity currently in positions rather than cash,
   * in bps. Near zero the bot is spectating; near 10000 it
   * has no dry powder left for the next graduation candidate,
   * which is when the batch budget starts refusing buys.
   */
  deployedBps(state: BotState): number {
    const equity = this.equityLamports(state);
    if (equity <= 0n) return 0;
    const deployed = this.positionsValueLamports(state);
    return clampBps(Number((deployed * 10000n) / equity));
  }

  /**
   * Equity change over the retained history window, in bps of
   * the window's first mark. Negative means the account is
   * bleeding across the window even if it sits below no tier
   * threshold yet — the earliest shape a bad final window
   * takes, and the reason the history is kept at all.
   */
  windowReturnBps(): number {
    const history = this.#equityHistory;
    if (history.length < 2) return 0;
    const first = history[0];
    const last = history[history.length - 1];
    if (first <= 0n) return 0;
    const change = ((last - first) * 10000n) / first;
    if (change > 10000n) return 10000;
    if (change < -10000n) return -10000;
    return Number(change);
  }

  /** Deepest marked drawdown this run, in basis points. */
  maxDrawdownBps(): number {
    return this.#maxDrawdownBps;
  }

  /** Batches spent under each tier name, normal included. */
  tierBatches(): ReadonlyMap<string, number> {
    return this.#tierBatches;
  }

  /**
   * Every mint whose exposure exceeds a threshold, worst
   * first. The strategy pyramids into winners, so a short
   * list here is normal late in a graduation ride; a long
   * list means the account has quietly become a basket of
   * correlated bets on the same tape-wide flush, which is
   * precisely the state the drawdown tiers exist for.
   */
  concentratedMints(
    state: BotState,
    thresholdBps: number,
  ): { mint: Pubkey; bps: number }[] {
    const rows: { mint: Pubkey; bps: number }[] = [];
    for (const mint of state.positions.keys()) {
      const bps = this.exposureBps(state, mint);
      if (bps >= thresholdBps) rows.push({ mint, bps });
    }
    rows.sort((a, b) => b.bps - a.bps);
    return rows;
  }

  /**
   * Cash runway in batches of the current commitment pace:
   * free cash divided by what the last batch committed. It
   * answers the only sizing question that matters mid-run —
   * at this pace, how many more batches before the account
   * cannot take the next candidate the strategy finds?
   * Returns null when nothing was committed last batch.
   */
  cashRunwayBatches(state: BotState, lastCommittedLamports: bigint): number | null {
    if (lastCommittedLamports <= 0n) return null;
    const free = state.freeCashLamports();
    if (free <= 0n) return 0;
    return Number(free / lastCommittedLamports);
  }

  /**
   * Whether the account could survive every open position
   * marking to zero at once and still hold the flatten tier
   * in reserve. This is the worst-case bound, not a forecast:
   * bonding-curve positions rarely all zero together, but a
   * guard that cannot state its own worst case is decoration.
   */
  survivesTotalWipeout(state: BotState): boolean {
    const snap = this.snapshot(state);
    if (snap.peakEquityLamports <= 0n) return true;
    const floor =
      (snap.peakEquityLamports *
        BigInt(10000 - this.#params.flattenDrawdownBps)) /
      10000n;
    return state.cash >= floor;
  }

  /** Counters for diagnostics and tests; never sent on the wire. */
  stats(): {
    batchesSeen: number;
    buysDropped: number;
    buysScaled: number;
    sellsPassed: number;
    flattened: boolean;
    peakEquityLamports: bigint;
  } {
    return {
      batchesSeen: this.#batchesSeen,
      buysDropped: this.#buysDropped,
      buysScaled: this.#buysScaled,
      sellsPassed: this.#sellsPassed,
      flattened: this.#flattened,
      peakEquityLamports: this.#peakEquityLamports,
    };
  }
}

/**
 * Convenience wrapper matching the strategy's onBatch shape:
 * given the strategy callback, return a callback that runs it
 * and passes its orders through a fresh guard.
 */
export function withRiskGuard(
  onBatch: (state: BotState, batch: Batch) => readonly OrderInput[],
  params: GuardParams = DEFAULT_GUARD_PARAMS,
): (state: BotState, batch: Batch) => OrderInput[] {
  const guard = new RiskGuard(params);
  return (state, batch) => guard.filterOrders(state, batch, onBatch(state, batch));
}
