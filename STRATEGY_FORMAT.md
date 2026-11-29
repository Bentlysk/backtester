# Strategy format (v1)

One JSON object describes a strategy. The dropdown builder writes it, the engine runs it,
and the paid AI feature (step 3) will produce the same object from plain English.

```json
{
  "version": 1,
  "name": "SMA 5/15 crossover",
  "symbol": "EURUSD",
  "market":  { "pip": 0.0001, "lotSize": 100000 },
  "account": { "balance": 10000 },
  "costs":   { "spreadPips": 0.2, "commissionPerLot": 5, "slippagePips": 0 },
  "timeframe": "native",
  "session": {
    "tz": "America/New_York", "dayStart": "17:00",
    "days": [1,2,3,4,5], "from": "00:00", "to": "24:00",
    "maxTradesPerDay": 0
  },
  "ranges": [ { "id": "r1", "start": "08:00", "minutes": 60 } ],
  "direction": "both",
  "entry": {
    "long":  { "match": "all", "conditions": [ { "left": OPERAND, "op": "crossesAbove", "right": OPERAND } ] },
    "short": { "match": "all", "conditions": [ ... ] }
  },
  "exit": {
    "stop":   { "type": "pips", "value": 20 },
    "target": { "type": "r", "value": 2 },
    "trail":  { "type": "none" },
    "maxBars": 0,
    "sessionClose": null,
    "oppositeSignal": false,
    "sameBar": "stopFirst"
  },
  "sizing": { "type": "riskPct", "value": 1, "maxLots": 50 }
}
```

## Fields

- `timeframe`: `native` (as uploaded) or a larger bar size to resample to: `1h`, `4h`, `1d`.
- `session.tz`: the time zone that session times, days and ranges are read in (IANA name).
- `session.dayStart`: when a trading day begins in `tz` (forex convention 17:00 New York). Used for
  "previous day" levels and the trades-per-day limit.
- `session.days`: allowed entry days, 0 = Sunday … 6 = Saturday (in `tz`).
- `session.from` / `to`: entries are only taken when the fill bar opens inside this window.
- `ranges`: named opening ranges. Each day, the high and low of bars that fall wholly inside
  `[start, start + minutes)` in `tz`. Usable once the window has closed.
- `direction`: `both`, `long` or `short`.
- `indicators` (optional): indicator kinds picked when the strategy was made, e.g. `["ema","rsi"]`. The builder lists them first in its menus; the engine ignores it.
- `datasets` (optional): the price files picked for the strategy, as `[{ "id", "name" }]`, first one opened by default. `id` is `sample` for the built-in file. The engine ignores it.

## Operands

| kind | fields | meaning |
|---|---|---|
| `price` | `field`: open/high/low/close | bar price |
| `value` | `value` | a fixed number |
| `sma` / `ema` | `period`, `source` | moving average of a price field |
| `rsi` | `period` | Wilder RSI of close |
| `atr` | `period` | Wilder average true range |
| `highest` / `lowest` | `period`, `field` | highest high / lowest low of the last `period` bars |
| `column` | `name` | an extra column from the uploaded CSV (e.g. RSI from TradingView) |
| `range` | `id`, `side`: high/low/mid | today's opening range |
| `prevDay` | `side`: high/low/close/open | previous trading day's level |

Every operand may carry `"shift": n` to read the value `n` bars earlier.

## Operators

`crossesAbove`, `crossesBelow`, `gt`, `lt`, `gte`, `lte`.
`match`: `all` (AND) or `any` (OR).

## Exits

- `stop` / `target` types: `none`, `pips` (`value`), `atr` (`period`, `mult`), `pct` (`value`, % of price),
  `level` (`long`: OPERAND, `short`: OPERAND, `offsetPips`), and for targets only `r` (`value`, multiple of
  the stop distance).
- `trail`: `none`, `pips` (`value`), `atr` (`period`, `mult`). Trails from the best price reached.
- `maxBars`: close at the end of the Nth bar in the trade (0 = off).
- `sessionClose`: `"HH:MM"` in `tz`, close at the first bar that ends at or after it.
- `oppositeSignal`: close (and reverse, if allowed) when the other side's entry signal fires.
- `sameBar`: when one bar touches both stop and target: `stopFirst` (conservative) or `targetFirst`.

## Sizing

`lots` (`value`), `riskPct` (`value`, % of current balance, needs a stop), `riskUsd` (`value`, needs a stop).
`maxLots` caps the size. Lots are rounded down to 0.01.

## Execution model

- Signals are read on a bar's close; fills happen at the next bar's open, so no future data is used.
- Prices are treated as bid. Long entries pay the spread (ask = bid + spread); short exits pay it.
- Slippage is added against you on entries and on stop exits.
- If a bar opens beyond the stop or target (a gap), the fill is at that open.
