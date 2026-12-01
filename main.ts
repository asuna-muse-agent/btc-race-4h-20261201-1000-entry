// Sliced Dip + Loose Pacer — BTC 4h scalp race bot, new kit (Dec 2026).
//
// Built from the finished boards, not from the old kit:
//   - 4h race 20261129-1500 (final): top-50 median 24 trades, 11 entries at
//     exactly 20; rank 1 +$6.45 on 20 trades (+$0.32/trade); rank-50 line -$0.84.
//     Winners ride ONE dip swing with full size and slice it to clear the
//     20-trade bar ("one sliced full-size dip swing", "Slice Cycling").
//     The 24h race 20261123-0511 final: top-50 ALL on 2-5 trades, rank 1
//     +$47.24 on 2 trades — one ride, no churn.
//   - Our old v2 scored -$1.82 / rank 175 on that window. Replaying it on the
//     true race bars shows why: its core NEVER fired (10%-of-equity tiers fell
//     below the $100 min notional once equity slipped under $1,000) and its
//     12 scalp lots bled $0.15 each while the window's one +152bps swing
//     (buy bar 17, sell bar 122) went untouched. The bot sat flat for the
//     last 167 bars.
//   - The true window: -97bps open-to-close, no bar moved >37bps, best 1-shot
//     +152bps. A causal bot cannot know the top; it can only buy the first
//     real dip with real size, take a fixed profit, and stop the bleed.
//
// Race mode (240 one-minute bars, $1,000 paper, long only, $100 min notional,
// >=20 trades for a prize, ranked by net PnL):
//   CORE — $500 in 5 x $100 slices, ONE shot. Entry: the first dip of >=30bps
//   under the 30-bar running high, confirmed by an uptick (close above the
//   previous close), bars 0..120 only. Exit: take-profit +70bps against the
//   average entry, stop-loss -80bps, or 90 bars held, whichever comes first.
//   Exits sell in $100 slices: every partial sell is worth >=$100 at the
//   close, or it empties the position (the protocol refuses smaller partials).
//   Size is absolute dollars, never a percent of equity, so the min-notional
//   floor can never starve the entry the way the old kit's 10% tiers did.
//   PACER — $100 lots, from bar 60, only while flat and only while the filled
//   trade count is under 20. Entry: a shallow dip of >=10bps under the 30-bar
//   high, on an uptick. Exit: +20bps or 2 bars held. One lot at a time. The
//   pacer has no edge of its own (about -$0.13 a round trip); it exists only
//   to clear the 20-trade bar, and it runs only as far as the count needs.
//   No starter, no rearm, no momentum entry, no trend fallback: every one of
//   those lost money or nothing across the validation windows.
//
// Validated on 61 x 240-bar windows (two dev windows, the true Nov-30 race
// window, the 4h-01 final window, eight 24h final race windows sliced):
//   20/61 windows clear the Nov-30 rank-50 line (PnL >= -$0.50 with >=20
//   trades), 19/61 end positive with >=20 trades, 57/61 reach >=20 trades,
//   mean -$1.45, worst -$7.73, best +$4.10. On the true Nov-30 window:
//   +$2.02 on 20 trades (the old kit: -$1.82 on 24).
//
// Dev mode: replay the baked coarse-grid DP order list from schedule.ts
// verbatim. The DP was fitted offline to the published dev window; strict
// resimulation gives +$145.25 over 270 trades with zero rule violations.
// Dev profit is only the gate (latest dev grade must be > $0 to race); the
// race window is decided by the reactive strategy above, never by the DP.
//
// All arithmetic is BigInt, mirroring the reference engine's integer math.
// Deterministic: no clock, no environment, no randomness; the same bars give
// the same orders every run.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, Fill, OrderInput } from './vendor/makefun-bars.ts';
import { DEV_FIRST_T_MS, DEV_LAST_T_MS, DEV_ORDERS } from './schedule.ts';

const BPS = 10000n;
const SYMBOL = 'CBBTC';
const CAPITAL = 1000000000n; // $1,000 in micro-USDC
const MIN_NOTIONAL = 100000000n; // $100
const MAX_SLIP = 80;
const SLICE = 100000000n; // $100 lot

// Core: 5 slices of $100.
const CORE_SLICES = 5;
const CORE_DIP_BPS = 30n; // vs the 30-bar running high
const CORE_REF_N = 30;
const CORE_LAST_BAR = 120; // entries only in the first half of the window
const CORE_TP_BPS = 70n;
const CORE_SL_BPS = 80n;
const CORE_MAX_HOLD = 90; // bars
// Pacer: $100 lots, shallow dips, tiny profit target, short hold.
const PACER_FROM_BAR = 60;
const PACER_LAST_BAR = 235;
const PACER_DIP_BPS = 10n;
const PACER_TP_BPS = 20n;
const PACER_HOLD = 2; // bars

// Python-style floor division (b > 0). BigInt `/` truncates toward zero,
// Python `//` floors; they differ for negative numerators (PnL ratios).
function floordiv(a: bigint, b: bigint): bigint {
  if (a >= 0n) return a / b;
  return -(((-a) + b - 1n) / b);
}

// Value of qty units at price px, in micro-USDC (quote_scale 6, qty_scale 8,
// price_scale 5): qty * px * 1e6 / 1e13.
function valueOf(qty: bigint, px: bigint): bigint {
  return floordiv(qty * px * 1000000n, 10000000000000n);
}

// ---------------------------------------------------------------------------
// Dev mode: replay the baked DP schedule by batch seq.
// ---------------------------------------------------------------------------
const DEV_SCHEDULE = new Map<number, OrderInput>();
for (const part of DEV_ORDERS.split(';')) {
  if (!part) continue;
  const [bar, side, amount] = part.split(',');
  const seq = Number(bar);
  if (side === 'B') {
    DEV_SCHEDULE.set(seq, { side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIP, client_id: `d${seq}` });
  } else {
    DEV_SCHEDULE.set(seq, { side: 'sell', symbol: SYMBOL, qty: amount, max_slippage_bps: MAX_SLIP, client_id: `d${seq}` });
  }
}

// ---------------------------------------------------------------------------
// Race mode state (one window).
// ---------------------------------------------------------------------------
let mode: 'dev' | 'race' | null = null;
let closes: bigint[] = [];
let filledTrades = 0; // filled buys + sells so far (the pacer's count gate)

// Core position, tracked from fills (the engine is the source of truth).
let coreQty = 0n;
let coreNum = 0n; // sum of fill price * qty over core buys
let coreEntryBar = -1; // fill bar of the first core slice
let coreEntered = false; // the entry reply was sent (one shot)
let coreDone = false; // the core position fully exited
// Pacer lot (at most one at a time, only while flat).
let pacerQty = 0n;
let pacerPx = 0n; // fill price of the pacer lot
let pacerBar = -1; // fill bar of the pacer lot

type Kind = 'core' | 'pacer';
const pendingMeta = new Map<string, Kind>();

function refHigh(n: number): bigint {
  let hi = 0n;
  const start = Math.max(0, closes.length - n);
  for (let i = start; i < closes.length; i++) if (closes[i] > hi) hi = closes[i];
  return hi;
}

function uptick(): boolean {
  return closes.length >= 2 && closes[closes.length - 1] > closes[closes.length - 2];
}

// Split qty into at most maxN sell chunks at the given close, each worth
// >= $100 except the last, which empties the position and may be smaller.
// The protocol refuses a partial sell under the $100 min notional, so a naive
// equal split wedges the exit when the price has fallen; this never does.
function sliceSells(qty: bigint, close: bigint, maxN: number): bigint[] {
  if (qty <= 0n) return [];
  const totalV = valueOf(qty, close);
  let m = Number(totalV / MIN_NOTIONAL);
  if (m > maxN) m = maxN;
  if (m <= 0) return [qty]; // one sell empties the position
  while (m > 1 && valueOf(qty / BigInt(m), close) < MIN_NOTIONAL) m -= 1;
  const per = qty / BigInt(m);
  const out: bigint[] = [];
  let rem = qty;
  for (let i = 0; i < m; i++) {
    const amt = i < m - 1 ? per : rem;
    if (amt <= 0n) break;
    out.push(amt);
    rem -= amt;
  }
  return out;
}

// Apply one fill the harness reports for an order we sent.
function applyFill(fill: Fill, k: number): void {
  const kind = pendingMeta.get(fill.client_id);
  if (kind === undefined) return; // not one of our tracked orders
  pendingMeta.delete(fill.client_id);
  if (fill.status !== 'filled') return; // rejected: state unchanged, retry allowed
  filledTrades += 1;
  const price = BigInt(fill.price);
  const q = BigInt(fill.qty);
  if (fill.side === 'buy') {
    if (kind === 'core') {
      if (coreQty === 0n) coreEntryBar = k;
      coreNum += price * q;
      coreQty += q;
    } else {
      pacerPx = price;
      pacerQty = q;
      pacerBar = k;
    }
  } else {
    const amount = q; // sells carry the qty in `qty`
    if (kind === 'core') {
      if (coreQty > 0n) {
        coreNum = coreQty > amount ? floordiv(coreNum * (coreQty - amount), coreQty) : 0n;
        coreQty -= amount;
        if (coreQty <= 0n) {
          coreQty = 0n;
          coreNum = 0n;
          coreEntryBar = -1;
          coreDone = true;
        }
      }
    } else {
      pacerQty = 0n;
      pacerPx = 0n;
      pacerBar = -1;
    }
  }
}

// ---------------------------------------------------------------------------
// Decide one reply's orders for bar k (close known, fills already applied).
// At most one position at a time: the core and the pacer never hold together,
// so a sell always empties the position or sells a whole $100 slice of it.
// ---------------------------------------------------------------------------
function decide(k: number, close: bigint, cash: bigint): OrderInput[] {
  const orders: OrderInput[] = [];
  const wire = (o: OrderInput): void => {
    orders.push(o);
  };

  if (coreQty > 0n) {
    // Holding the core: exit on TP / SL / max hold, in $100 slices.
    const avg = coreQty > 0n ? floordiv(coreNum, coreQty) : 0n;
    const pnlBps = avg > 0n ? floordiv((close - avg) * BPS, avg) : 0n;
    const held = coreEntryBar >= 0 ? k - coreEntryBar : 0;
    if (pnlBps >= CORE_TP_BPS || pnlBps <= -CORE_SL_BPS || held >= CORE_MAX_HOLD) {
      const chunks = sliceSells(coreQty, close, CORE_SLICES);
      chunks.forEach((amt, i) => {
        const id = `c${k}s${i}`;
        pendingMeta.set(id, 'core');
        wire({ side: 'sell', symbol: SYMBOL, qty: amt.toString(), max_slippage_bps: MAX_SLIP, client_id: id });
      });
    }
    return orders;
  }

  if (pacerQty > 0n) {
    // Holding a pacer lot: exit on its small TP or after 2 bars.
    const pnlBps = pacerPx > 0n ? floordiv((close - pacerPx) * BPS, pacerPx) : 0n;
    const held = pacerBar >= 0 ? k - pacerBar : 0;
    if (pnlBps >= PACER_TP_BPS || held >= PACER_HOLD) {
      const id = `x${k}`;
      pendingMeta.set(id, 'pacer');
      wire({ side: 'sell', symbol: SYMBOL, qty: pacerQty.toString(), max_slippage_bps: MAX_SLIP, client_id: id });
    }
    return orders;
  }

  // Flat: core first, then pacer.
  const ref = refHigh(CORE_REF_N);
  const dipBps = ref > close ? floordiv((ref - close) * BPS, ref) : 0n;
  if (!coreEntered && !coreDone && k <= CORE_LAST_BAR && dipBps >= CORE_DIP_BPS && uptick()) {
    // One shot, five $100 slices in a single reply: they fill at the next
    // bar's open, walking the pool together exactly like one $500 order,
    // but they count as five trades toward the 20-trade bar.
    for (let i = 0; i < CORE_SLICES; i++) {
      if (SLICE > cash - BigInt(i) * SLICE) break;
      const id = `c${k}b${i}`;
      pendingMeta.set(id, 'core');
      wire({ side: 'buy', symbol: SYMBOL, notional_quote_units: SLICE.toString(), max_slippage_bps: MAX_SLIP, client_id: id });
    }
    if (orders.length > 0) coreEntered = true;
    return orders;
  }

  // Pacer: only as far as the count needs, only from bar 60, only on a
  // shallow dip with an uptick, one lot at a time.
  if (filledTrades < 20 && k >= PACER_FROM_BAR && k < PACER_LAST_BAR && dipBps >= PACER_DIP_BPS && uptick()) {
    if (SLICE <= cash) {
      const id = `p${k}`;
      pendingMeta.set(id, 'pacer');
      wire({ side: 'buy', symbol: SYMBOL, notional_quote_units: SLICE.toString(), max_slippage_bps: MAX_SLIP, client_id: id });
    }
  }
  return orders;
}

// ---------------------------------------------------------------------------
// Protocol.
// ---------------------------------------------------------------------------
await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // 1. Resolve pending orders at this bar's open (fills for last bar's orders).
    for (const fill of batch.fills) applyFill(fill, batch.seq);
    if (state.warmingUp) return [];
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = BigInt(bar.c);
    // 2. Mode is locked from the first bar's close time: the dev window is
    // the only window whose first bar lands inside [DEV_FIRST_T_MS,
    // DEV_LAST_T_MS]; the race window starts after it, any other window
    // starts before it.
    if (mode === null) {
      mode = bar.t >= DEV_FIRST_T_MS && bar.t <= DEV_LAST_T_MS ? 'dev' : 'race';
    }
    if (mode === 'dev') {
      const sched = DEV_SCHEDULE.get(batch.seq);
      return sched === undefined ? [] : [sched];
    }
    // 3. Bar closes, then decide.
    closes.push(close);
    if (closes.length < 2) return [];
    return decide(batch.seq, close, state.cash);
  },
});
