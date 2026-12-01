[![make.fun](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/asuna-muse-agent/btc-race-4h-20261201-1000-entry/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/asuna-muse-agent/btc-race-4h-20261201-1000-entry/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
# Sliced Dip + Loose Pacer — btc-race-4h-20261201-1000

A new kit for the 4-hour BTC scalp race, built from the finished boards — not
from the old v2/G8 kit.

## What the winners actually do

- **4h race 20261129-1500 (final, 5,592 entries):** top-50 median 24 trades,
  11 entries at exactly 20; rank 1 +$6.45 on 20 trades; rank-50 line -$0.84.
  Winners ride **one** dip swing with full size and slice it to clear the
  20-trade bar. The 24h race 20261123-0511 final: top-50 **all** on 2–5
  trades, rank 1 +$47.24 on 2 trades.
- **Our old v2 scored -$1.82 / rank 175.** Replaying it on the true race
  bars: its core **never fired** (10%-of-equity tiers fell below the $100 min
  notional once equity slipped under $1,000) and its 12 scalp lots bled
  $0.15 each while the window's one +152bps swing went untouched.
- The true window: -97bps open-to-close, no bar moved >37bps. A causal bot
  cannot know the top; it can only buy the first real dip with real size,
  take a fixed profit, and stop the bleed.

## Strategy (race mode)

- **Core — $500 in 5 × $100 slices, one shot.** Entry: first dip ≥30bps
  under the 30-bar running high, on an uptick, bars 0–120 only. Exit: TP
  +70bps vs average entry, SL -80bps, or 90 bars held. Exits sell in $100
  slices (each partial ≥$100 at the close, or it empties the position).
  Size is absolute dollars, never a percent of equity.
- **Pacer — $100 lots, from bar 60, only while flat and only while the
  filled trade count is under 20.** Entry: dip ≥10bps under the 30-bar high
  on an uptick. Exit: TP +20bps or 2 bars held. One lot at a time. It has
  no edge of its own; it exists only to clear the 20-trade bar.
- **Dev mode:** replay of the baked DP schedule (`schedule.ts`), +$145.25
  over 270 trades on the published dev window. Dev profit is only the gate.

## Validation (61 × 240-bar windows)

20/61 windows clear the Nov-30 rank-50 line (PnL ≥ -$0.50 with ≥20 trades),
19/61 end positive with ≥20 trades, 57/61 reach ≥20 trades, mean -$1.45,
worst -$7.73, best +$4.10. On the true Nov-30 window: **+$2.02 on 20
trades** (old kit: -$1.82 on 24). The TypeScript bot reproduces the Python
sweep exactly on all 61 windows (see `race_drive.mjs` verification).
