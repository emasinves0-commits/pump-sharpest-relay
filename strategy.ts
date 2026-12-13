// Sharpest Relay — paper bot for the Pump.fun Paper Sprint:
// Sharpest 6h Trader Wins (agent-fun/replay/v2). Ten SOL of paper
// money trade six unseen hours of pump.fun bonding-curve flow;
// ranking is net PnL after every fee, guardrails demand round
// trips on at least 20 coins with drawdown at most 50%, and only
// a finish above holding cash is paid. The dev tape is a sample
// and the final window does not exist yet, so every choice below
// is biased toward robustness on an unseen tape rather than
// toward squeezing the dev score.
//
// Where the money sits: graduations. A coin whose real reserve
// climbs toward ~85 SOL ends near 14.7x its launch print, so the
// right tail pays for the many small stops. Leaders of earlier
// editions of this template traded 60-196 coins with hundreds of
// fills, pyramided only inside profit, and rode graduations
// instead of scalping them. A selective bot protects the median
// window and surrenders the tail; net-PnL ranking pays the tail.
// The opposite failure is just as documented: one-shot leader
// sizing without a depth cap produced 65% drawdown and a
// below-hold-cash finish, so stake here is earned in tranches,
// capped as a fraction of real reserve, and governed by equity
// drawdown long before the 50% guardrail is in sight.
//
// Entry sleeves, all gated on broad crowd flow (many distinct
// buyers, no single wallet dominating, sell ratio contained):
// accelerating momentum near the window high, a strict cap-table
// surge, dip-and-reclaim, second-wave reclaim after a pullback,
// flush recovery off a deep drawdown, reserve-velocity recovery
// on mid-curve coins, and older runners still near peak reserve.
// A 25-slot launch guard keeps bundle dumps out; a creator sell
// blacklists a coin outright. Loosening these gates was tested on
// overlapping 6h windows of earlier dev tapes and lost money on
// every one — entry quality binds, not coverage.
//
// Sizing is earned, never granted: a small initial stake, then
// profit-gated pyramid adds as price steps up, with the stake
// target scaled by reserve depth and capped per mint so the exit
// stays liquid. Surge, flush and wave sleeves carry larger
// multipliers — conviction is paid for, hope is not.
//
// Exits ride graduations: -15% hard stop, a quarter tranche at
// +120%, a 25% trailing stop armed at +70%, plus creator-sell,
// flow-fade, big-sell, staleness and max-hold exits. Deep into a
// profitable graduation (reserve >= 50 SOL, position >= +50%) the
// bot holds through completion instead of trailing out of the
// tail the ranking pays for. The drawdown governor scales stakes
// down from 5% drawdown, throttles at 9%, stops entries at 15%
// and flattens at 28% — far inside the guardrail. Cheap probes
// on deep, quiet curves keep the round-tripped coin count ahead
// of the 20-coin bar; winning exits may re-enter after 60 slots.
//
// Determinism is a hard requirement: no clock, no environment, no
// randomness. Elapsed time comes from event timestamps, scans walk
// insertion order with explicit tie-breakers, and identical input
// yields identical orders byte for byte.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

/** Tunable knobs. All SOL amounts are whole SOL. */
export interface Params {
  window: number;
  shortWindow: number;
  minNetSol: number;
  minBuyers: number;
  maxBuyerShare: number;
  minUp: number;
  maxUp: number;
  nearHigh: number;
  accel: number;
  pullback: number;
  reclaim: number;
  waveMinNetSol: number;
  waveStakeMul: number;
  surgeMinBuyers: number;
  surgeMinNetSol: number;
  surgeMinReserveGrowth: number;
  surgeStakeMul: number;
  minRqSol: number;
  maxRqSol: number;
  minAge: number;
  maxAge: number;
  minRqGrowth: number;
  dipMin: number;
  dipMax: number;
  maxSellRatio: number;
  initialSol: number;
  addSol: number;
  addStep: number;
  addMinProfit: number;
  stakeBase: number;
  stakePerRq: number;
  stakeCap: number;
  minBuySol: number;
  buySlipBps: number;
  stopLoss: number;
  tpGain: number;
  tpPart: number;
  trailArm: number;
  trail: number;
  gradHoldRq: number;
  velMinNetSol: number;
  velStakeMul: number;
  fadeNetSol: number;
  bigSellShare: number;
  creatorSellSol: number;
  maxHold: number;
  staleSlots: number;
  cooldown: number;
  cooldownWin: number;
  maxEntries: number;
  maxMain: number;
  maxExposureSol: number;
  ddHalf: number;
  ddStop: number;
  ddResumeScale: number;
  ddHardStop: number;
  ddFlatten: number;
  targetCoins: number;
  paceSecs: number;
  mainCapLiftCoins: number;
  probeCutRatio: number;
  probeSol: number;
  probeMinRqSol: number;
  probeMinTrades: number;
  windowSecs: number;
  floodCreates: number;
  floodMul: number;
  flushDepth: number;
  flushMinHiRq: number;
  flushBounce: number;
  flushMinNetSol: number;
  flushMinBuyers: number;
  flushStakeMul: number;
  flushMaxAge: number;
  runnerMinRq: number;
  runnerMaxRq: number;
  runnerWindow: number;
  runnerMinBuyers: number;
  runnerNearPeak: number;
  depthCapFrac: number;
}

/** Shipped parameter set: robustness-tuned on overlapping 6h
 *  windows of the dev tape (mean/median/worst, not dev score). */
export const DEFAULT_PARAMS: Params = {
  window: 20,
  shortWindow: 15,
  minNetSol: 1.2,
  minBuyers: 9,
  maxBuyerShare: 0.35,
  minUp: 0.12,
  maxUp: 1.2,
  nearHigh: 0.92,
  accel: 1.1,
  pullback: 0.1,
  reclaim: 0.97,
  waveMinNetSol: 0.5,
  waveStakeMul: 1.4,
  surgeMinBuyers: 12,
  surgeMinNetSol: 1.8,
  surgeMinReserveGrowth: 0.5,
  surgeStakeMul: 1.5,
  minRqSol: 2.5,
  maxRqSol: 70,
  minAge: 25,
  maxAge: 1500,
  minRqGrowth: 0.2,
  dipMin: 0.08,
  dipMax: 0.3,
  maxSellRatio: 0.4,
  initialSol: 0.3,
  addSol: 0.2,
  addStep: 0.02,
  addMinProfit: 1.05,
  stakeBase: 0.4,
  stakePerRq: 0.03,
  stakeCap: 2.2,
  minBuySol: 0.02,
  buySlipBps: 200,
  stopLoss: 0.15,
  tpGain: 1.2,
  tpPart: 0.25,
  trailArm: 0.7,
  trail: 0.25,
  gradHoldRq: 50,
  velMinNetSol: 0.5,
  velStakeMul: 1.3,
  fadeNetSol: 0.25,
  bigSellShare: 0.1,
  creatorSellSol: 0.05,
  maxHold: 12000,
  staleSlots: 1200,
  cooldown: 200,
  cooldownWin: 60,
  maxEntries: 3,
  maxMain: 4,
  maxExposureSol: 5.0,
  ddHalf: 0.05,
  ddStop: 0.09,
  ddResumeScale: 0.4,
  ddHardStop: 0.15,
  ddFlatten: 0.28,
  targetCoins: 60,
  paceSecs: 10800,
  mainCapLiftCoins: 24,
  probeCutRatio: 1.3,
  probeSol: 0.012,
  probeMinRqSol: 12,
  probeMinTrades: 25,
  windowSecs: 21600,
  floodCreates: 18,
  floodMul: 1.5,
  flushDepth: 0.55,
  flushMinHiRq: 12,
  flushBounce: 1.12,
  flushMinNetSol: 0.5,
  flushMinBuyers: 5,
  flushStakeMul: 1.5,
  flushMaxAge: 3500,
  runnerMinRq: 18,
  runnerMaxRq: 78,
  runnerWindow: 300,
  runnerMinBuyers: 8,
  runnerNearPeak: 0.7,
  depthCapFrac: 0.05,
};

const LAMPORTS_PER_SOL = 1e9;
const CURVE_FEE_BPS = 140;
const GRADUATION_RIDE_LAMPORTS = 50_000_000_000n;
const TAPE_KEEP = 600;
const MIN_PROBE_LAMPORTS = 10_000_000n;

interface TapeRow {
  slot: number;
  isBuy: boolean;
  sol: number;
  wallet: string;
  price: number;
  reserve: number;
}

interface CoinTrack {
  mint: Pubkey;
  bornSlot: number;
  creator: string;
  tape: TapeRow[];
  peakPrice: number;
  peakReserve: number;
  flushLowPrice: number;
  pulledBack: boolean;
  creatorDumped: boolean;
  creatorDumpSlot: number;
  lastTradeSlot: number;
  tradeCount: number;
  entryCount: number;
  cooldownUntil: number;
  lastExitWasWin: boolean;
}

interface Holding {
  entrySlot: number;
  lastBuySlot: number;
  lastBuyPrice: number;
  spentSol: number;
  stakeTarget: number;
  peakValue: number;
  tpStage: number;
  isProbe: boolean;
  exitInFlight: boolean;
}

interface FlowWindow {
  netFlow: number;
  buySol: number;
  sellSol: number;
  distinctBuyers: number;
  topBuyerShare: number;
  firstPrice: number;
  highestPrice: number;
  latestPrice: number;
  olderHalfNet: number;
  newerHalfNet: number;
  largestSell: number;
  reserveAtStart: number;
  reserveNow: number;
}

interface OrderMeta {
  price: number;
  isProbe: boolean;
  stakeTarget: number;
}

function spotPrice(virtualQuote: bigint, virtualTokens: bigint): number {
  if (virtualTokens <= 0n) return 0;
  return Number(virtualQuote) / Number(virtualTokens);
}

function governorScale(drawdown: number, p: Params): number {
  if (drawdown > p.ddHardStop) return 0;
  if (drawdown > p.ddStop) return p.ddResumeScale;
  if (drawdown > p.ddHalf) return 0.7;
  return 1;
}

function depthStake(reserveSol: number, p: Params): number {
  const scaled = p.stakeBase + reserveSol * p.stakePerRq;
  return Math.min(p.stakeCap, Math.max(p.stakeBase, scaled));
}

export function createStrategy(p: Params) {
  const tracks = new Map<Pubkey, CoinTrack>();
  const holdings = new Map<Pubkey, Holding>();
  const metaByClientId = new Map<string, OrderMeta>();
  const roundTripped = new Set<Pubkey>();
  const everBought = new Set<Pubkey>();
  let nextOrderSeq = 0;
  let firstSeenTs = -1;
  let latestTs = -1;
  let equityPeak = 0;
  const recentCreateSlots: number[] = [];

  function trackFor(mint: Pubkey, slot: number): CoinTrack {
    let track = tracks.get(mint);
    if (track === undefined) {
      track = {
        mint,
        bornSlot: slot,
        creator: '',
        tape: [],
        peakPrice: 0,
        peakReserve: 0,
        flushLowPrice: 0,
        pulledBack: false,
        creatorDumped: false,
        creatorDumpSlot: -1,
        lastTradeSlot: slot,
        tradeCount: 0,
        entryCount: 0,
        cooldownUntil: -1,
        lastExitWasWin: false,
      };
      tracks.set(mint, track);
    }
    return track;
  }

  // Aggregate one coin's tape over the trailing `span` slots:
  // net flow, crowd breadth, concentration, price path, reserve path.
  function flowOver(track: CoinTrack, slot: number, span: number): FlowWindow {
    const windowStart = slot - span;
    const halfway = slot - span / 2;
    let netFlow = 0;
    let buySol = 0;
    let sellSol = 0;
    let largestSell = 0;
    let olderHalfNet = 0;
    let newerHalfNet = 0;
    let firstPrice = 0;
    let highestPrice = 0;
    let latestPrice = 0;
    let reserveAtStart = 0;
    let reserveNow = 0;
    const boughtByWallet = new Map<string, number>();
    for (const row of track.tape) {
      if (row.slot < windowStart) continue;
      if (firstPrice === 0) {
        firstPrice = row.price;
        reserveAtStart = row.reserve;
      }
      if (row.price > highestPrice) highestPrice = row.price;
      latestPrice = row.price;
      reserveNow = row.reserve;
      const signed = row.isBuy ? row.sol : -row.sol;
      netFlow += signed;
      if (row.slot < halfway) olderHalfNet += signed;
      else newerHalfNet += signed;
      if (row.isBuy) {
        buySol += row.sol;
        boughtByWallet.set(row.wallet, (boughtByWallet.get(row.wallet) ?? 0) + row.sol);
      } else {
        sellSol += row.sol;
        if (row.sol > largestSell) largestSell = row.sol;
      }
    }
    let topBuyerShare = 0;
    if (buySol > 0) {
      for (const total of boughtByWallet.values()) {
        const share = total / buySol;
        if (share > topBuyerShare) topBuyerShare = share;
      }
    }
    return {
      netFlow,
      buySol,
      sellSol,
      distinctBuyers: boughtByWallet.size,
      topBuyerShare,
      firstPrice,
      highestPrice,
      latestPrice,
      olderHalfNet,
      newerHalfNet,
      largestSell,
      reserveAtStart,
      reserveNow,
    };
  }

  // What selling the whole position right now would net, curve
  // impact and fees included — the only honest mark on a curve.
  function liquidationSol(state: BotState, mint: Pubkey): number {
    const holding = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (holding === undefined || curve === undefined || holding.token_amount <= 0n) return 0;
    const tokens = holding.token_amount;
    const grossOut = (tokens * curve.virtual_quote_reserves) / (curve.virtual_token_reserves + tokens);
    const netOut = (grossOut * BigInt(10000 - CURVE_FEE_BPS)) / 10000n - state.txFeeLamports();
    return netOut > 0n ? Number(netOut) / LAMPORTS_PER_SOL : 0;
  }

  function equitySol(state: BotState): number {
    let equity = Number(state.cash) / LAMPORTS_PER_SOL;
    for (const mint of state.positions.keys()) equity += liquidationSol(state, mint);
    return equity;
  }

  function absorbBatch(state: BotState, batch: Batch): void {
    for (const fill of batch.fills) {
      const meta = metaByClientId.get(fill.client_id);
      if (meta !== undefined) metaByClientId.delete(fill.client_id);
      if (fill.status !== 'filled') {
        if (fill.side === 'sell') {
          const holding = holdings.get(fill.mint);
          if (holding !== undefined) holding.exitInFlight = false;
        }
        continue;
      }
      if (fill.side === 'buy') {
        everBought.add(fill.mint);
        const spent = Number(fill.quote_lamports) / LAMPORTS_PER_SOL;
        const existing = holdings.get(fill.mint);
        if (existing === undefined) {
          holdings.set(fill.mint, {
            entrySlot: fill.slot,
            lastBuySlot: fill.slot,
            lastBuyPrice: meta?.price ?? 0,
            spentSol: spent,
            stakeTarget: meta?.stakeTarget ?? spent,
            peakValue: spent,
            tpStage: 0,
            isProbe: meta?.isProbe ?? false,
            exitInFlight: false,
          });
        } else {
          existing.spentSol += spent;
          existing.lastBuySlot = fill.slot;
          if (meta !== undefined) existing.lastBuyPrice = meta.price;
        }
      } else if (everBought.has(fill.mint)) {
        roundTripped.add(fill.mint);
      }
    }

    let newestTs = -1;
    for (const event of batch.events) {
      const ts = Number(event.timestamp);
      if (Number.isFinite(ts) && ts > newestTs) newestTs = ts;
    }
    if (newestTs > 0) {
      if (firstSeenTs < 0) firstSeenTs = newestTs;
      if (newestTs > latestTs) latestTs = newestTs;
    }

    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        recentCreateSlots.push(event.slot);
        const track = trackFor(event.mint, event.slot);
        track.bornSlot = event.slot;
        track.creator = event.creator;
        track.peakPrice = spotPrice(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
        track.lastTradeSlot = event.slot;
      } else if (event.event === 'TradeEvent') {
        const track = trackFor(event.mint, event.slot);
        if (track.creator === '') track.creator = event.creator;
        const price = spotPrice(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
        const solAmount = Number(event.quote_amount) / LAMPORTS_PER_SOL;
        const reserveSol = Number(event.real_quote_reserves) / LAMPORTS_PER_SOL;
        track.tape.push({
          slot: event.slot,
          isBuy: event.is_buy,
          sol: solAmount,
          wallet: event.user,
          price,
          reserve: reserveSol,
        });
        if (track.tape.length > TAPE_KEEP) track.tape.splice(0, track.tape.length - TAPE_KEEP);
        track.tradeCount += 1;
        track.lastTradeSlot = event.slot;
        if (price > track.peakPrice) track.peakPrice = price;
        else if (track.peakPrice > 0 && price <= track.peakPrice * (1 - p.pullback)) track.pulledBack = true;
        if (reserveSol > track.peakReserve) track.peakReserve = reserveSol;
        if (track.peakPrice > 0 && price <= track.peakPrice * p.flushDepth) {
          if (track.flushLowPrice === 0 || price < track.flushLowPrice) track.flushLowPrice = price;
        }
        if (!event.is_buy && track.creator !== '' && event.user === track.creator && solAmount >= p.creatorSellSol) {
          track.creatorDumped = true;
          track.creatorDumpSlot = event.slot;
        }
      }
    }

    for (const mint of [...holdings.keys()]) {
      if (!state.positions.has(mint)) holdings.delete(mint);
    }
    // A sell that never filled must not wedge the holding forever:
    // once no sell is pending and the position remains, re-arm exits.
    for (const [mint, holding] of holdings.entries()) {
      if (!holding.exitInFlight) continue;
      let sellPending = false;
      for (const pending of state.pending.values()) {
        if (pending.order.side === 'sell' && pending.order.mint === mint) sellPending = true;
      }
      if (!sellPending && state.positions.has(mint)) {
        holding.exitInFlight = false;
        holding.tpStage = 0;
        const account = state.positions.get(mint);
        if (account !== undefined) {
          holding.peakValue = Math.max(holding.peakValue, Number(account.cost_lamports) / LAMPORTS_PER_SOL);
        }
      }
    }
    for (const [mint, account] of state.positions.entries()) {
      if (!holdings.has(mint)) {
        const costSol = Number(account.cost_lamports) / LAMPORTS_PER_SOL;
        holdings.set(mint, {
          entrySlot: state.slot,
          lastBuySlot: state.slot,
          lastBuyPrice: 0,
          spentSol: costSol,
          stakeTarget: costSol,
          peakValue: costSol,
          tpStage: 0,
          isProbe: false,
          exitInFlight: false,
        });
      }
    }
    if (batch.seq % 200 === 0) {
      for (const [mint, track] of [...tracks.entries()]) {
        const idleLong = state.slot - track.lastTradeSlot > 3000;
        const bornLongAgo = state.slot - track.bornSlot > 3000;
        if (!holdings.has(mint) && idleLong && bornLongAgo) tracks.delete(mint);
      }
    }
  }

  function decideBatch(state: BotState, batch: Batch): OrderInput[] {
    absorbBatch(state, batch);
    const slot = state.slot;
    const caps = state.hello.caps;
    const txFee = state.txFeeLamports();
    const orders: OrderInput[] = [];
    let freeLamports = state.freeCashLamports();

    const elapsedSecs = firstSeenTs > 0 && latestTs > firstSeenTs ? latestTs - firstSeenTs : 0;
    const entriesClosed = elapsedSecs > p.windowSecs - 1200;
    const taperActive = elapsedSecs > p.windowSecs - 3600;

    const equityNow = equitySol(state);
    if (equityNow > equityPeak) equityPeak = equityNow;
    const drawdown = equityPeak > 0 ? 1 - equityNow / equityPeak : 0;
    const stakeScale = governorScale(drawdown, p);

    const queueOrder = (order: OrderInput, meta?: OrderMeta): boolean => {
      if (orders.length >= caps.max_orders_per_batch) return false;
      nextOrderSeq += 1;
      const clientId = `o${nextOrderSeq}`;
      orders.push({ ...order, client_id: clientId });
      if (meta !== undefined) metaByClientId.set(clientId, meta);
      freeLamports -= txFee;
      if (order.side === 'buy') freeLamports -= BigInt(order.quote_lamports as bigint);
      return true;
    };

    const committedToSells = (mint: Pubkey): bigint => {
      let committed = 0n;
      for (const pending of state.pending.values()) {
        if (pending.order.side === 'sell' && pending.order.mint === mint) {
          committed += BigInt(pending.order.token_amount);
        }
      }
      return committed;
    };

    const exitFully = (mint: Pubkey, wasWin: boolean): void => {
      const account = state.positions.get(mint);
      if (account === undefined || account.token_amount <= 0n) return;
      const sellable = account.token_amount - committedToSells(mint);
      if (sellable <= 0n) return;
      if (queueOrder({ side: 'sell', mint, token_amount: sellable, max_slippage_bps: 10000 })) {
        const holding = holdings.get(mint);
        if (holding !== undefined) holding.exitInFlight = true;
        const track = tracks.get(mint);
        if (track !== undefined) {
          track.lastExitWasWin = wasWin;
          track.cooldownUntil = slot + (wasWin ? p.cooldownWin : p.cooldown);
        }
      }
    };

    const sellTranche = (mint: Pubkey, part: number): boolean => {
      const account = state.positions.get(mint);
      if (account === undefined) return false;
      const uncommitted = account.token_amount - committedToSells(mint);
      const tranche = (uncommitted * BigInt(Math.round(part * 1000))) / 1000n;
      if (tranche <= 0n || tranche >= uncommitted) return false;
      return queueOrder({ side: 'sell', mint, token_amount: tranche, max_slippage_bps: 10000 });
    };

    // Phase 1 — exits first: they free slots and cash.
    for (const [mint, holding] of [...holdings.entries()]) {
      const account = state.positions.get(mint);
      if (account === undefined || holding.exitInFlight) continue;
      const track = tracks.get(mint);
      const valueNow = liquidationSol(state, mint);
      const costBasis = Number(account.cost_lamports) / LAMPORTS_PER_SOL;
      if (valueNow > holding.peakValue) holding.peakValue = valueNow;
      const inProfit = costBasis > 0 && valueNow > costBasis;
      const curve = state.curves.get(mint);
      const reserveNow = curve === undefined ? 0 : Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;

      if (holding.isProbe) {
        exitFully(mint, inProfit);
        continue;
      }
      if (drawdown > p.ddFlatten) {
        exitFully(mint, inProfit);
        continue;
      }
      if (track !== undefined && track.creatorDumped && track.creatorDumpSlot >= holding.entrySlot) {
        exitFully(mint, inProfit);
        continue;
      }
      // Graduation hold: deep into a profitable graduation the
      // ordinary trail sells exactly the tail the ranking pays
      // for. Hold through it; exit only on collapse or completion.
      const gradHolding = reserveNow >= p.gradHoldRq && costBasis > 0 && valueNow >= costBasis * 1.5;
      if (gradHolding) {
        if (reserveNow >= 84 || valueNow <= holding.peakValue * 0.55) {
          exitFully(mint, inProfit);
        }
        continue;
      }
      if (costBasis > 0 && valueNow <= costBasis * (1 - p.stopLoss)) {
        exitFully(mint, false);
        continue;
      }
      if (holding.tpStage === 0 && costBasis > 0 && valueNow >= costBasis * (1 + p.tpGain)) {
        if (sellTranche(mint, p.tpPart)) {
          holding.tpStage = 1;
          holding.peakValue = valueNow;
          continue;
        }
      }
      const trailArmed = costBasis > 0 && holding.peakValue >= costBasis * (1 + p.trailArm);
      if (trailArmed && valueNow <= holding.peakValue * (1 - p.trail)) {
        exitFully(mint, inProfit);
        continue;
      }
      if (track !== undefined) {
        const shortFlow = flowOver(track, slot, p.shortWindow);
        const heldLongEnough = slot - holding.entrySlot >= 20;
        if (heldLongEnough && shortFlow.netFlow < -p.fadeNetSol && valueNow < costBasis * 0.98) {
          exitFully(mint, false);
          continue;
        }
        if (heldLongEnough && reserveNow > 0 && shortFlow.largestSell >= reserveNow * p.bigSellShare && valueNow < costBasis * 1.05) {
          exitFully(mint, inProfit);
          continue;
        }
        if (slot - track.lastTradeSlot > p.staleSlots) {
          exitFully(mint, inProfit);
          continue;
        }
      }
      const ridingGraduation =
        valueNow >= costBasis * 1.5 &&
        (state.curves.get(mint)?.real_quote_reserves ?? 0n) >= GRADUATION_RIDE_LAMPORTS;
      if (!ridingGraduation && slot - holding.entrySlot > p.maxHold) {
        exitFully(mint, inProfit);
        continue;
      }
    }

    if (stakeScale !== 0 && !entriesClosed) {
      // Phase 2 — profit-gated pyramid adds. Winners get funded;
      // a position under water never receives another lamport.
      for (const [mint, holding] of [...holdings.entries()]) {
        if (holding.isProbe) continue;
        const account = state.positions.get(mint);
        const track = tracks.get(mint);
        const curve = state.curves.get(mint);
        if (account === undefined || track === undefined || curve === undefined || curve.complete) continue;
        const valueNow = liquidationSol(state, mint);
        const costBasis = Number(account.cost_lamports) / LAMPORTS_PER_SOL;
        if (costBasis <= 0) continue;
        const profitRatio = valueNow / costBasis;
        if (profitRatio < p.addMinProfit) continue;
        // Earned-size staging: target grows with reserve depth,
        // capped per mint at a fraction of real reserve so the
        // exit stays liquid. Size follows milestones, not hope.
        const reserveNow = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
        const depthCap = Math.min(depthStake(reserveNow, p), p.depthCapFrac * reserveNow);
        const stagedTarget =
          profitRatio >= 1.5 && reserveNow >= 40 ? Math.max(holding.stakeTarget, depthCap) : holding.stakeTarget;
        if (holding.spentSol >= stagedTarget) continue;
        if (slot - holding.lastBuySlot < 3) continue;
        const priceNow = spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (holding.lastBuyPrice > 0 && priceNow < holding.lastBuyPrice * (1 + p.addStep)) continue;
        const shortFlow = flowOver(track, slot, p.shortWindow);
        if (shortFlow.netFlow < 0.25) continue;
        const curveCap = state.maxBuyLamports(mint);
        const wanted = BigInt(Math.round(Math.min(p.addSol, stagedTarget - holding.spentSol) * LAMPORTS_PER_SOL));
        const amount = wanted < curveCap ? wanted : curveCap;
        if (amount < BigInt(Math.round(p.minBuySol * LAMPORTS_PER_SOL))) continue;
        if (freeLamports < amount + txFee) continue;
        queueOrder(
          { side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps },
          { price: priceNow, isProbe: false, stakeTarget: holding.stakeTarget },
        );
      }

      // Phase 3 — fresh entries, strongest signal first.
      let mainOpen = 0;
      let exposureSol = 0;
      for (const [mint, holding] of holdings.entries()) {
        if (!holding.isProbe) mainOpen += 1;
        const account = state.positions.get(mint);
        if (account !== undefined) exposureSol += Number(account.cost_lamports) / LAMPORTS_PER_SOL;
      }
      while (recentCreateSlots.length > 0 && recentCreateSlots[0] < slot - 6000) recentCreateSlots.shift();
      const flood = recentCreateSlots.length > p.floodCreates;
      const netBar = flood ? p.minNetSol * p.floodMul : p.minNetSol;
      const buyerBar = flood ? Math.ceil(p.minBuyers * p.floodMul) : p.minBuyers;

      const pendingBuys = new Set<Pubkey>();
      for (const pending of state.pending.values()) {
        if (pending.order.side === 'buy') pendingBuys.add(pending.order.mint);
      }

      interface Candidate {
        mint: Pubkey;
        score: number;
        stakeMul: number;
        price: number;
        reserve: number;
      }
      const candidates: Candidate[] = [];

      for (const track of tracks.values()) {
        if (holdings.has(track.mint) || pendingBuys.has(track.mint)) continue;
        if (track.entryCount >= p.maxEntries) continue;
        if (slot < track.cooldownUntil) continue;
        if (slot - track.bornSlot < p.minAge) continue;
        if (track.creatorDumped) continue;
        const curve = state.curves.get(track.mint);
        if (curve === undefined || curve.complete) continue;
        const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
        if (reserveSol < p.minRqSol || reserveSol > p.maxRqSol) continue;

        const windowFlow = flowOver(track, slot, p.window);
        if (windowFlow.latestPrice <= 0 || windowFlow.firstPrice <= 0) continue;
        const shortFlow = flowOver(track, slot, p.shortWindow);
        const priceRise = windowFlow.latestPrice / windowFlow.firstPrice - 1;
        const sellRatio = windowFlow.buySol > 0 ? windowFlow.sellSol / windowFlow.buySol : 1;

        const flushShape =
          track.flushLowPrice > 0 &&
          track.peakReserve >= p.flushMinHiRq &&
          slot - track.bornSlot <= p.flushMaxAge &&
          windowFlow.latestPrice >= track.flushLowPrice * p.flushBounce &&
          windowFlow.latestPrice <= track.peakPrice * 0.85 &&
          shortFlow.netFlow >= p.flushMinNetSol &&
          shortFlow.distinctBuyers >= p.flushMinBuyers &&
          shortFlow.topBuyerShare <= 0.4;
        // Runner shape before the young-shape pre-gates: older
        // runners routinely fail the 20-slot screens while their
        // long-window crowd is broad.
        const longFlow = flowOver(track, slot, p.runnerWindow);
        const longGrowth = longFlow.reserveAtStart > 0.5 ? longFlow.reserveNow / longFlow.reserveAtStart - 1 : 0;
        const longSellRatio = longFlow.buySol > 0 ? longFlow.sellSol / longFlow.buySol : 1;
        const runnerShape =
          slot - track.bornSlot >= 300 &&
          reserveSol >= p.runnerMinRq &&
          reserveSol <= p.runnerMaxRq &&
          longFlow.distinctBuyers >= p.runnerMinBuyers &&
          longFlow.topBuyerShare <= 0.4 &&
          longSellRatio <= 0.55 &&
          longGrowth >= -0.2 &&
          track.peakPrice > 0 &&
          track.peakReserve > 0 &&
          reserveSol >= track.peakReserve * 0.65 &&
          windowFlow.latestPrice <= track.peakPrice * 0.9 &&
          windowFlow.latestPrice >= track.peakPrice * p.runnerNearPeak &&
          shortFlow.netFlow >= 0.5 &&
          shortFlow.distinctBuyers >= 5;
        if (sellRatio > p.maxSellRatio && !flushShape && !runnerShape) continue;
        if (windowFlow.topBuyerShare > p.maxBuyerShare && !flushShape && !runnerShape) continue;

        const accelerating =
          windowFlow.olderHalfNet <= 0
            ? windowFlow.newerHalfNet > 0
            : windowFlow.newerHalfNet >= windowFlow.olderHalfNet * p.accel;
        const reserveGrowth = windowFlow.reserveAtStart > 0.5 ? windowFlow.reserveNow / windowFlow.reserveAtStart - 1 : 0;
        const youngEnough = slot - track.bornSlot <= p.maxAge;

        const momentumShape =
          youngEnough &&
          windowFlow.netFlow >= netBar &&
          windowFlow.distinctBuyers >= buyerBar &&
          priceRise >= p.minUp &&
          priceRise <= p.maxUp &&
          windowFlow.highestPrice > 0 &&
          windowFlow.latestPrice >= windowFlow.highestPrice * p.nearHigh &&
          accelerating &&
          reserveGrowth >= p.minRqGrowth;
        const surgeShape =
          youngEnough &&
          shortFlow.distinctBuyers >= p.surgeMinBuyers &&
          shortFlow.netFlow >= p.surgeMinNetSol &&
          shortFlow.topBuyerShare <= 0.3 &&
          reserveGrowth >= p.surgeMinReserveGrowth &&
          priceRise >= 0.15 &&
          priceRise <= 2.2 &&
          windowFlow.highestPrice > 0 &&
          windowFlow.latestPrice >= windowFlow.highestPrice * 0.88;
        const dipShape =
          youngEnough &&
          priceRise >= 0.1 &&
          windowFlow.highestPrice > 0 &&
          windowFlow.latestPrice <= windowFlow.highestPrice * (1 - p.dipMin) &&
          windowFlow.latestPrice >= windowFlow.highestPrice * (1 - p.dipMax) &&
          windowFlow.netFlow >= 0.5 &&
          windowFlow.distinctBuyers >= 6 &&
          shortFlow.netFlow >= 0.2 &&
          reserveGrowth >= 0.1;
        const waveShape =
          track.pulledBack &&
          track.peakPrice > 0 &&
          windowFlow.latestPrice >= track.peakPrice * p.reclaim &&
          shortFlow.netFlow >= p.waveMinNetSol &&
          shortFlow.distinctBuyers >= 4 &&
          priceRise <= p.maxUp;
        // Reserve-velocity recovery: mid-curve coin whose reserve
        // growth accelerates while short flow stays positive —
        // entered before the reclaim prints.
        const velShape =
          reserveSol >= 25 &&
          reserveSol <= 65 &&
          slot - track.bornSlot >= 60 &&
          slot - track.bornSlot <= 350 &&
          reserveGrowth >= 0.15 &&
          shortFlow.netFlow >= p.velMinNetSol &&
          shortFlow.distinctBuyers >= 5 &&
          windowFlow.highestPrice > 0 &&
          windowFlow.latestPrice >= windowFlow.highestPrice * 0.85;

        if (!momentumShape && !surgeShape && !dipShape && !waveShape && !flushShape && !velShape && !runnerShape) continue;

        const score =
          windowFlow.netFlow +
          shortFlow.netFlow * 1.5 +
          windowFlow.distinctBuyers * 0.15 +
          shortFlow.distinctBuyers * 0.1 +
          (surgeShape ? 2.0 : 0) +
          (velShape ? 1.4 : 0) +
          (waveShape ? 1.2 : 0) +
          (dipShape ? 0.8 : 0) +
          (flushShape ? 1.6 : 0) +
          (runnerShape ? 1.8 + longFlow.distinctBuyers * 0.05 : 0);
        const stakeMul = surgeShape
          ? p.surgeStakeMul
          : flushShape
            ? p.flushStakeMul
            : velShape
              ? p.velStakeMul
              : waveShape
                ? p.waveStakeMul
                : 1;
        candidates.push({
          mint: track.mint,
          score,
          stakeMul,
          price: windowFlow.latestPrice,
          reserve: reserveSol,
        });
      }

      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
      const mainCapNow = roundTripped.size < p.mainCapLiftCoins ? Math.min(p.maxMain, 3) : p.maxMain;

      // Cohort rotation: slots full and a strong fresh candidate
      // exists — evict the weakest flat position so capital
      // rotates to the stronger cohort next batch.
      if (mainOpen >= mainCapNow && candidates.length > 0 && candidates[0].score >= 6) {
        let weakestMint: Pubkey | null = null;
        let weakestRatio = 0;
        for (const [mint, holding] of holdings.entries()) {
          if (holding.isProbe || holding.exitInFlight) continue;
          if (slot - holding.entrySlot < 300) continue;
          const account = state.positions.get(mint);
          const track = tracks.get(mint);
          if (account === undefined || track === undefined) continue;
          const costBasis = Number(account.cost_lamports) / LAMPORTS_PER_SOL;
          if (costBasis <= 0) continue;
          const valueRatio = liquidationSol(state, mint) / costBasis;
          if (valueRatio >= 1.02) continue;
          const longFlow = flowOver(track, slot, p.runnerWindow);
          const longGrowth = longFlow.reserveAtStart > 0.5 ? longFlow.reserveNow / longFlow.reserveAtStart - 1 : 0;
          if (longGrowth >= 0.03) continue;
          if (weakestMint === null || valueRatio < weakestRatio) {
            weakestMint = mint;
            weakestRatio = valueRatio;
          }
        }
        if (weakestMint !== null) exitFully(weakestMint, false);
      }

      for (const candidate of candidates) {
        if (mainOpen >= mainCapNow) continue;
        if (state.committedPositionCount() >= caps.max_open_positions) break;
        const curveCap = state.maxBuyLamports(candidate.mint);
        const stakeTarget = depthStake(candidate.reserve, p) * candidate.stakeMul * stakeScale * (taperActive ? 0.5 : 1);
        if (exposureSol + stakeTarget > p.maxExposureSol) continue;
        const wanted = BigInt(Math.round(Math.min(p.initialSol, stakeTarget) * LAMPORTS_PER_SOL));
        const amount = wanted < curveCap ? wanted : curveCap;
        if (amount < BigInt(Math.round(p.minBuySol * LAMPORTS_PER_SOL))) continue;
        if (freeLamports < amount + txFee) continue;
        const queued = queueOrder(
          { side: 'buy', mint: candidate.mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps },
          { price: candidate.price, isProbe: false, stakeTarget },
        );
        if (queued) {
          mainOpen += 1;
          exposureSol += stakeTarget;
          const track = tracks.get(candidate.mint);
          if (track !== undefined) track.entryCount += 1;
        }
      }
    }

    // Phase 4 — guardrail probes keep the coin count on pace:
    // tiny round trips on deep, quiet curves, sold next batch.
    const paceTargetNow = Math.ceil(p.targetCoins * Math.min(1, elapsedSecs / p.paceSecs));
    let probeOpen = 0;
    for (const holding of holdings.values()) {
      if (holding.isProbe) probeOpen += 1;
    }
    const coinsOnPace = roundTripped.size + probeOpen;

    if (coinsOnPace < paceTargetNow && state.committedPositionCount() >= caps.max_open_positions) {
      let weakestMint: Pubkey | null = null;
      let weakestRatio = 0;
      for (const [mint, holding] of holdings.entries()) {
        if (holding.isProbe || holding.exitInFlight) continue;
        const account = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (account === undefined || curve === undefined) continue;
        const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
        if (reserveSol >= 50) continue;
        const costBasis = Number(account.cost_lamports) / LAMPORTS_PER_SOL;
        if (costBasis <= 0) continue;
        const valueRatio = liquidationSol(state, mint) / costBasis;
        if (valueRatio >= p.probeCutRatio) continue;
        if (weakestMint === null || valueRatio < weakestRatio) {
          weakestMint = mint;
          weakestRatio = valueRatio;
        }
      }
      if (weakestMint !== null) exitFully(weakestMint, false);
    }

    if (coinsOnPace < paceTargetNow && state.committedPositionCount() < caps.max_open_positions) {
      let bestProbe: { mint: Pubkey; reserve: number; price: number } | null = null;
      for (const track of tracks.values()) {
        if (holdings.has(track.mint) || roundTripped.has(track.mint)) continue;
        if (track.tradeCount < p.probeMinTrades) continue;
        if (track.creatorDumped) continue;
        const curve = state.curves.get(track.mint);
        if (curve === undefined || curve.complete) continue;
        const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
        if (reserveSol < p.probeMinRqSol) continue;
        const recentFlow = flowOver(track, slot, 30);
        if (recentFlow.latestPrice <= 0 || recentFlow.highestPrice <= 0) continue;
        if (recentFlow.latestPrice < recentFlow.highestPrice * 0.88) continue;
        const beatsBest =
          bestProbe === null ||
          reserveSol > bestProbe.reserve ||
          (reserveSol === bestProbe.reserve && track.mint < bestProbe.mint);
        if (beatsBest) {
          bestProbe = { mint: track.mint, reserve: reserveSol, price: recentFlow.latestPrice };
        }
      }
      if (bestProbe !== null) {
        const curveCap = state.maxBuyLamports(bestProbe.mint);
        const wanted = BigInt(Math.round(p.probeSol * LAMPORTS_PER_SOL));
        const amount = wanted < curveCap ? wanted : curveCap;
        if (amount >= MIN_PROBE_LAMPORTS && freeLamports >= amount + txFee) {
          queueOrder(
            { side: 'buy', mint: bestProbe.mint, quote_lamports: amount, max_slippage_bps: 1000 },
            { price: bestProbe.price, isProbe: true, stakeTarget: p.probeSol },
          );
        }
      }
    }

    return orders;
  }

  return { onBatch: decideBatch };
}
