# Can the review of the bids be trusted? (plan P8.3)

The review before this one graded every bid against the rival's secret odds for that round. Measured that way **best play loses as much as loose play** (against Mara 1.06 and 1.11 of a match, summed over its bids), so the grades said little about the player. This is what replaced it, and how it was checked.

## What a player is told

1. **Errors.** A bid is an Inaccuracy (3 points of win chance or more), a Mistake (6) or a Blunder (12) only if another card was better by that much in *both* measures: against perfect play, and against what the rival could be expected to bid from its earlier bids.
2. **Missed reads.** From round 4, where one card of the rival's was more likely than not, and the best answer to it was worth at least 6 points more than the bid. Not against Sable and Echo.
3. **The pattern.** Whether the player's own card could be guessed from their earlier bids.

## Where the numbers come from

- **The last seven cards are solved exactly** (nine when the prize order is known). The solver agrees with the bots' own at up to six cards, and takes about a quarter of a second for seven.
- **Before that** they come from the Expert's network, read from both seats and averaged.
- **Which perfect rival?** At eight cards the network's values are off by about 2.5 points, but the loss of a bid was off by 6 to 8. The reason: many mixes are perfect or nearly so, small errors decide which one a solver returns, and a bid can look bad against one of them and fine against the next. So a bid is held against the mix that is kindest to it, among those within 2 points of perfect (half a point where the numbers are exact).

## Check 1: are the errors real?

`network.md`: every card of the hand, judged once by the network and once exactly. Eleven runs with different seeds, one line each; positions come from loose, strong and random play against Mara.

```bash
cd web
node scripts/bench-coach.mjs --check 8 --seconds 100 --seed 61   # 61 to 64
node scripts/bench-coach.mjs --check 9 --seconds 170 --seed 41   # 41 to 47; needs about 400 MB each
```

| Cards in hand | Positions | Called an error | Really one | Real errors of 6 points or more that were found |
|---:|---:|---:|---:|---:|
| 8 | 60 | 55 | 54 (98%) | 47 of 48 |
| 9 | 27 | 36 | 36 (100%) | 32 of 33 |

- "Really one" means that the bid gave away at least 1 point by the exact numbers.
- Four earlier runs at eight cards (58 positions) had one position where the network was plainly wrong, and 7 of 105 calls were false. So **the app checks an error at eight cards with the exact solver** before it says so. That takes a few seconds, and few matches need it.
- Ten cards and more can't be checked this way: a solution would take many minutes.

## Check 2: does it tell players apart?

`calibration.md`: 24 matches a line, reviewed as the app does it.

```bash
node scripts/bench-coach.mjs --rivals beginner --styles "best play" --games 24 --seed 5
```

| Player | Errors per match | Easy to read (share of matches) |
|---|---:|---:|
| best play (the search bot's own mix) | 0.0 (one in 96 matches) | 0–4% |
| strong (Mara's network) | 0.0 | 50–71% |
| loose (one of the three cards nearest the prize) | 0.0–0.1 | 83–92% |
| match the prize | 0.0–0.2 | 100% |
| random | 1.1–1.4 | 0% |

- **Loose play has few errors, and that is right.** Against perfect play its bids give away 0.04 of a match in all. It loses (8% against Sable) because its next card is easy to guess, which is what the pattern says.
- **The limits of the pattern** were chosen on 470 other matches: the evidence that the cards follow the prizes is at least 90%, and at least 40% of them were guessed.

## Check 3: are the missed reads right?

Against the mix the rival was really playing in that round, the named card was better in 93% of 214 cases against Pip, Juno and Mara (96%, 88% and 94%) in the matches the limits were chosen on. In the 24-match lines of `calibration.md`, which have few cases each, it was 71 to 100%. **Against Sable and Echo it was 18 to 64%**, no better than a coin: they change how they bid as they read the player. The app shows no reads against those two.

## Not covered

- The other rules (quick games, discarded ties, open order) use the same code with their own models. A test reviews a match in each, but they weren't calibrated.
- The players are simulated. Real ones mix habits, and a friend may change theirs during a match.
