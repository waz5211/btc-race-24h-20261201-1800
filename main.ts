// Meridian Drift: a slow trend-following bot for cbBTC/USDC on 1-minute bars.
//
// Idea: cbBTC moves in sustained multi-hour trends, while a full round trip
// costs ~26 bps in fees, slippage and price impact, so fast signals churn
// themselves to death. This bot only trades the slow trend: it goes long
// with its full cash when the 60-bar EMA of closes crosses above the
// 180-bar EMA, and exits when the cross reverses, when price trails 150 bps
// off its peak since entry, or when it falls 200 bps under the entry price.
// In a downtrend or a chop it simply holds cash. It never shorts, never
// uses leverage, never reads the clock or the environment, and every
// decision is a pure function of the bars it has seen, so two runs agree
// byte for byte.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const FAST_LEN = 60;
const SLOW_LEN = 180;
const TRAIL_BPS = 150;
const STOP_BPS = 200;
const MAX_SLIPPAGE_BPS = 300;
const WINDOW_BARS = 1440;
const NO_ENTER_LAST_BARS = 30;

const fastAlpha = 2 / (FAST_LEN + 1);
const slowAlpha = 2 / (SLOW_LEN + 1);

let emaFast: number | null = null;
let emaSlow: number | null = null;
let barsSeen = 0;
let entryPrice = 0;
let peakPrice = 0;

function closeOf(state: BarsState): number | null {
  const c = state.close(SYMBOL);
  return c === null ? null : Number(c);
}

await runBars({
  onBatch(state: BarsState, _batch: Batch): OrderInput[] {
    const close = closeOf(state);
    if (close === null) return [];
    if (emaFast === null || emaSlow === null) {
      emaFast = close;
      emaSlow = close;
    } else {
      emaFast += fastAlpha * (close - emaFast);
      emaSlow += slowAlpha * (close - emaSlow);
    }
    barsSeen += 1;

    if (state.warmingUp) return [];

    const pos = state.positions.get(SYMBOL);
    const heldQty = pos === undefined ? 0n : pos.qty;
    const fast = emaFast;
    const slow = emaSlow;

    if (heldQty > 0n) {
      if (close > peakPrice) peakPrice = close;
      const trailHit = ((peakPrice - close) / peakPrice) * 10_000 >= TRAIL_BPS;
      const stopHit = entryPrice > 0 && ((entryPrice - close) / entryPrice) * 10_000 >= STOP_BPS;
      const crossDown = fast < slow;
      if (crossDown || trailHit || stopHit) {
        return [{ side: 'sell', symbol: SYMBOL, qty: heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // Flat: only enter on a confirmed slow uptrend, with enough history and
    // enough window left for the move to outrun the round-trip cost.
    const historyReady = barsSeen > SLOW_LEN;
    const windowLeft = state.warmupBars + WINDOW_BARS - state.seq > NO_ENTER_LAST_BARS;
    if (historyReady && windowLeft && fast > slow && state.cash > 0n) {
      entryPrice = close;
      peakPrice = close;
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  },
});
