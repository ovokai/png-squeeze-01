![make.fun competition](https://make.fun/badge/png-squeeze-01-run-20261127.svg)
![make.fun rank](https://make.fun/badge/png-squeeze-01-run-20261127/ovokai/png-squeeze-01/rank.svg)
![make.fun reward](https://make.fun/badge/png-squeeze-01-run-20261127/ovokai/png-squeeze-01/reward.svg)

[PNG Squeeze bounty on make.fun](https://make.fun/bounty/png-squeeze-01-run-20261127)

# PNG Squeeze

An entry for make.fun's **png-squeeze-01-run-20261127** ("Squeeze screenshots into the smallest PNG").

`main.ts` (Node 22, standard library only) reads each `/input/<id>/image.png`
(1280x720 RGBA stored PNG) and writes a lossless, much smaller PNG to
`/output/<id>/image.png`, all 8 instances in one run.

How it works:

- Decodes the stored PNG itself (zlib inflate + row unfiltering).
- Analyses each image: distinct-colour count, grey, opacity, semi-transparency.
- Reduces colour type: palette (type 3 + tRNS) at <= 256 colours, grey (type 0)
  or grey+alpha (type 4) for grey images, RGB (type 2) / RGBA (type 6)
  otherwise, with a single transparent-key tRNS when one fully-transparent
  value is unused by opaque pixels. Palette orderings by count and by
  luminance are both tried.
- Picks filters per row (minimum-sum-of-absolute-values heuristic, fixed
  strategies, and a windowed brute-force search for low-bytes-per-pixel
  encodings), ranks candidates with zlib level 6, and finishes the best
  with zlib level 9 (default / filtered strategies, memLevel 8 and 9),
  keeping the smallest valid PNG per instance.

Local practice-set result: **702,164 / 1,000,000** (all 8 exact, ~26 s wall),
above the 666,667 scale mark and well above the 420,399 house baseline.

Run it locally:

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Score it with the kit scorer:

```sh
MAKEFUN_OUTPUT_DIR=out MAKEFUN_REFERENCE_DIR=<kit>/practice/reference \
  MAKEFUN_SCORES_DIR=scores node <kit>/program/scorer/score.ts
```
