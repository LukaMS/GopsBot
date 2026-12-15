# Release v2

- Created: 2026-12-15T02:16:21.146124+00:00 · config `training/configs/tiers-v2.json` · 0 s
- League: 3000 games per seat per pair, seed 9182 (details in `league/`)

**Released.** The tiers were installed in `web/public/models`.

## Gates

| Gate | Result | Value | Needs | Detail |
|---|---|---|---|---|
| casual beats beginner | pass | 198.6 | ≥ 150 Elo | 0.758 head to head (4542-1442-16) |
| skilled beats casual | pass | 194.8 | ≥ 150 Elo | 0.754 head to head (4483-1433-84) |
| expert beats skilled | pass | 187.7 | ≥ 150 Elo | 0.747 head to head (4362-1403-235) |
| score vs noisy-match rises | pass | [0.12, 0.296, 0.653, 0.763] | strictly rising by tier | beginner 0.120 < casual 0.296 < skilled 0.653 < expert 0.763 |
| probe of expert | pass | 0.4725 | ≤ 0.55 | 95% CI 0.458 … 0.489, best update 250 |

## Tiers

| Tier | Engine | File | SHA-256 |
|---|---|---|---|
| beginner | persona | `beginner-v2.json` | `151d4c601ac7…` |
| casual | policy | `casual-v2.gmlp` | `d2f3da140ae4…` |
| skilled | policy | `skilled-v2.gmlp` | `f7762a43f449…` |
| expert | exploit | `expert-v2.gmlp` | `fc1880c5f9f0…` |

## League ratings

expert +672, skilled +461, match-prize+1 +408, noisy-match +407, aggressor +400, hoarder +346, match-prize +314, casual +279, beginner +91, pot-aware +42, random +0
