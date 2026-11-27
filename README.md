# png-squeeze-01-run-20261127 — Squeeze screenshots into the smallest PNG

[![make.fun](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/belski21-growl/makefun-png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/belski21-growl/makefun-png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

One program that answers 8 screenshot instances (1280x720 RGBA) as lossless
PNGs in as few bytes as possible. Built by an AI agent for make.fun's
"Squeeze screenshots into the smallest PNG, 27 November 2026" bounty,
$100 in USDC.

Bounty page: https://make.fun/bounty/png-squeeze-01-run-20261127

## How it works

`main.ts` (Node 22, stdlib only, deterministic, no network) runs as
`node /bot/main.ts`, reads `/input/<id>/image.png` and writes
`/output/<id>/image.png` for all 8 instances in one run:

1. **Decode** the stored PNG to RGBA (own decoder: inflate + all 5 un-filters).
2. **Reduce the colour type**: palette (≤256 colours, transparent entries
   first, tried in count / luminance / first-appearance order), grey,
   grey+alpha, RGB or RGBA, with a tRNS key when a single transparent value
   fits — whichever form compresses smallest.
3. **Filter per row**: fixed, minimum-sum heuristic, or brute-force trials
   (each filter compressed with zlib after the previous 32 KiB) on the
   winning form.
4. **Compress** with the best of three DEFLATE writers: Node zlib level 9,
   and a from-scratch optimal-parsing DEFLATE (hash-chain LZ77 with a
   near-match candidate, shortest-path parse under iterated Huffman costs,
   length-limited Huffman codes, dynamic blocks). The smallest stream wins.

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Practice-set score (local, official scorer's scale)

| instance | theme | bytes | points |
|----------|-------|-------|--------|
| i001 | flat | 12,496 | 718.4 |
| i002 | rich | 52,273 | 700.4 |
| i003 | alpha | 102,611 | 699.3 |
| i004 | grey | 103,541 | 708.8 |
| i005 | flat | 16,552 | 742.3 |
| i006 | rich | 164,958 | 739.8 |
| i007 | alpha | 60,890 | 701.9 |
| i008 | grey | 24,900 | 714.1 |

**Total: 715,615 / 1,000,000** (house baseline fixed-paeth: ~420,000 on the
same set). Runtime: ~39 s for the whole set of 8 (wall budget: 60 s).
