# Strategy format (v2)

One JSON object describes a strategy. The flowchart builder writes it, the engine runs it,
and the paid AI feature will produce the same object from plain English.

v2 replaces v1's `entry` lists with `spaces`: flowcharts of bricks. v1 strategies still load; the engine
converts them on the way in (see "Older strategies" below) and they give the same trades.

```json
{
  "version": 2,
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
  "spaces": [ {
    "id": "s1",
    "title": "15 minute opening range",
    "primary": { "kind": "range", "id": "r1" },
    "bricks": {
      "b1": { "type": "indicator", "parent": "space", "operand": { "kind": "rsi", "period": 14 } },
      "b2": { "type": "branch", "parent": "b1", "op": "lt", "right": { "kind": "value", "value": 50 } },
      "b3": { "type": "branch", "parent": "b1", "op": "gt", "right": { "kind": "value", "value": 50 } },
      "b4": { "type": "condition", "parent": "b3", "operand": { "kind": "atr", "period": 14 }, "op": "rising", "bars": 3 },
      "b5": { "type": "action", "parent": "b4", "do": "buy" },
      "b6": { "type": "action", "parent": "b2", "do": "sell" }
    },
    "layout": { "space": { "x": 120, "y": 24 }, "b1": { "x": 140, "y": 112 } }
  } ],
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
- `indicators` (optional): indicator kinds picked when the strategy was made, e.g. `["ema","rsi"]`. The builder uses them first for new bricks; the engine ignores it.
- `datasets` (optional): the price files picked for the strategy, as `[{ "id", "name" }]`, first one opened by default. `id` is `sample` for the built-in file. The engine ignores it.

## Spaces and bricks

A space is one Conditions brick and its tree: `primary` says when the tree is checked, and `bricks` is the
tree. A strategy can hold several spaces; the builder shows them side by side in one canvas, each as a
Conditions brick at the top of its own tree, and every space is checked on every bar.

- `primary`: `null` (every bar) or `{ "kind": "range", "id": … }`. A range space is live from the bar its
  window closes until the end of that day (in `session.tz`); entries still only fill inside the session window. On other bars nothing inside it is checked.
- `title`: optional; when empty the builder names the space after its primary.
- Each brick has a `parent`: `"space"` for the top row, another brick's id, or `null` for a loose brick
  (shown faded and ignored by the engine). There are no loops.
- An `action` may have a list of parents (`"parent": ["b3", "b6"]`): several branches wired into one Buy, Sell
  or Close. It fires when any of them is reached on a bar. Every other brick has one parent. The builder
  keeps each tree under one space, so an action's parents are all in its own space.
- Brick ids are unique across all spaces of a strategy.
- `layout`: brick positions in the builder (`space` is the title). The engine never reads it.

| type | fields | meaning |
|---|---|---|
| `indicator` | `operand` | a value; its children are branches that test it |
| `branch` | `op`, `right` or `bars` | a test on the parent indicator's value; only under an indicator |
| `condition` | `operand`, `op`, `right` or `bars` | older: an indicator and one test in one brick (see below) |
| `other` | | true when none of the tests beside it are true |
| `action` | `do`: `buy`, `sell`, `close` | ends the path |

Branch and condition `op`: the operators below, plus `rising` / `falling` (the value now against `bars` bars
ago) and, for branches, `other`.

### How a bar is evaluated

On each bar's close the engine walks every live space from the top and follows **every** true branch, so the
order of bricks on the canvas never changes results. Indicators and actions are always passed through.
The actions reached decide the bar:

- Buy only: a long entry at the next bar's open. Sell only: a short entry. `direction` still filters these.
- Buy and Sell together: nothing, and the run counts it as a conflict (`flow.conflicts`).
- Close: an open trade closes at this bar's close (reason `close brick`); a Buy or Sell reached on the same bar
  can then open the next trade.

`run()` returns `flow`: `hits` and `trades` (per space id, then per brick id: bars that reached each brick,
trades opened from each action brick), `live` (live bars per space) and `conflicts`.

### Indicators always branch below

`normalize()` turns each `condition` brick into an `indicator` with one `branch` under it holding the test, and
moves the bricks that were under the condition under the branch; two such indicators side by side that read the
same value become one, with both branches under it. Trades are unchanged. A condition with an `other` beside it
is left as it is, since `other` only looks at the tests beside it.

### Older strategies (v1)

v1 had `entry.long` / `entry.short`, each `{ "match": "all" | "any", "conditions": [ { left, op, right } ] }`.
`normalize()` turns them into one space: `all` conditions become a chain of condition bricks ending in Buy
(long) or Sell (short); `any` conditions sit side by side, each with its own action. Those condition bricks are
then split into indicators and branches as above. When every rule needs
all its conditions and each one reads the same opening range, that range becomes the space's primary.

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
