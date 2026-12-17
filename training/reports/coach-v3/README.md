# Coach calibration: flat rounds and how readable the player was (plan 6.15)

`calibration.md` is the output of the committed script, on the shipped 13-card models:

```bash
cd web
node scripts/bench-coach.mjs --rivals beginner,skilled,expert,echo --styles random,match-prize,match-prize+1,equilibrium --games 30 --seed 1 --markdown ../training/reports/coach-v3/calibration.md
```

It took about 9 minutes on one core. Each cell is 30 seeded matches of one bidding style against one rival, reviewed the way the app reviews a match. The styles and grades are described in `../coach-v2/README.md`; the grade columns here repeat that run's numbers exactly, because plan 6.15 changed no grade. The three new columns are on the right.

## Flat rounds

For every graded round the review counts the cards in hand that were as good as the best one: within the Best limit (0.5% of win chance) of it, against the mix the rival was playing. A round is **flat** when at least two thirds of the hand was (`FLAT_SHARE` in `web/src/game/review.ts`). A Best in a flat round is shown as "Best · flat" and left out of the review's headline counts.

| Style against rival | Score | Best | Flat rounds | Share of the Bests that were in flat rounds |
|---|---:|---:|---:|---:|
| random, Pip | 33% | 26% | 11% | 37% |
| match-prize, Pip | 87% | 57% | 24% | 40% |
| random, Mara | 3% | 34% | 26% | 77% |
| match-prize, Mara | 10% | 25% | 8% | 31% |
| equilibrium, Mara | 47% | 42% | 11% | 25% |
| random, Sable | 0% | 42% | 28% | 64% |
| match-prize, Sable | 0% | 26% | 25% | 87% |
| match-prize+1, Sable | 0% | 40% | 38% | 92% |
| equilibrium, Sable | 47% | 63% | 27% | 42% |
| match-prize, Echo | 0% | 28% | 28% | 94% |

Flat rounds are mostly the rounds played well behind (or well ahead): once the match is nearly settled every card is worth about the same. That is why a style that loses every match to Sable gets nearly all of its Bests there, and why the share is lower in the even matches.

The threshold hardly matters. In a probe of 100 graded bids against Sable (three games each of random, match-prize and equilibrium), the share of rounds called flat was 36–40% at one half of the hand, 31–36% at two thirds and 29–32% at three quarters: a round is usually either sharp or flat throughout.

## The read

Sable and Echo keep a posterior over ways the player might bid (`OpponentModel` in `web/src/bot/exploit.ts`). The coach's replay returns it, summed by family, as it stood at each of the rival's bids. A **read** is the model putting at least 90% (`READ_SHARE` in `web/src/game/readability.ts`) on one kind of bidder and keeping it there to its last bid; the round is the first one from which that held. The kinds are prize-matcher (the model's face-value and rank matchers together), random, balanced (the equilibrium mix) and, for Echo, the habits it learned from earlier matches.

| Style | Sable's read (games of 30, median round) | Echo's read |
|---|---|---|
| match-prize | prize-matcher 30 (round 3) | prize-matcher 30 (round 2) |
| match-prize+1 | prize-matcher 30 (round 3) | prize-matcher 30 (round 3) |
| random | random 20 (round 5), no read 9, prize-matcher 1 (round 10) | random 25 (round 6), no read 5 |
| equilibrium | balanced 17 (round 7), no read 9, prize-matcher 4 (round 4) | balanced 15 (round 8), no read 13, learned habit 2 (round 6) |

- **The plan's check:** a strict prize-matcher against Sable is read as a prize-matcher in every one of 30 games, by round 3 in the median game.
- **The model can be wrong.** In 4 of 30 games it took an equilibrium bidder for a prize-matcher, and once a random bidder. The review reports what the model concluded, and gives the count of bids within one of the prize beside it so the player can check it against their own bids.
- **Why the two matchers are one kind.** A player who bids the prize itself always holds the same cards as the prizes left, so "the card nearest the prize's value" and "the card in the prize's place" are the same card, and the model can't tell the families apart. In three probe games the face-value family alone stayed between 0.52 and 0.86 from round 4 on, while the two together were at 0.98 or more.
- Echo runs learn from the earlier matches of the same run, as in the app.

## Not covered

The variants (quick games, ties discard, open hand) were not calibrated. 30 games a cell, one seed. The simulated styles are fixed; real players mix habits.
