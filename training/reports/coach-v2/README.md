# Coach calibration: grading against the rival faced (plan 6.14)

`calibration.md` is the output of the committed script, on the shipped 13-card models:

```bash
cd web
node scripts/bench-coach.mjs --rivals beginner,casual,skilled,expert,echo --games 30 --seed 1 --markdown ../training/reports/coach-v2/calibration.md
```

It takes about 15 minutes on one core. Each cell is 30 seeded matches of one bidding style against one rival, reviewed the way the app reviews a match: the rival's rounds are replayed through a fresh engine for the mix it played, the Expert's search values every bid against that mix and against perfect play, and `reviewRound` (`web/src/game/review.ts`) grades it.

## The styles

- **random:** any card in hand, equally likely.
- **match-prize:** the card nearest the prize, every time.
- **match-prize+1:** one over the prize.
- **equilibrium:** the search bot's own mix. Sound play that takes no notice of the rival.
- **best-reply:** the best reply to the mix the rival is about to play, as the coach values it. It sees the rival's mix, which no player can.

## The grades

A bid's loss is the best expected match score against the rival's mix minus the bid's own, in win chance. The limits are the ones the perfect-play review used: Best under 0.5%, Good under 2%, an Inaccuracy's worth under 5%, a Mistake's under 12%, a Blunder's above that. The loss against perfect play decides the name:

- A bid that gave away less than 2% against perfect play is **sound** and is never called an error. If it cost under 5% against the rival it is Good, and from 5% up it is a **Missed chance**.
- An unsound bid is an **Inaccuracy**, **Mistake** or **Blunder** by what it cost against the rival.

"Mistake level or worse" in the table is every bid that cost 5% or more against the rival, whatever its name: Missed chance, Mistake and Blunder together.

## The plan's checks

| Check | Target | Result | Before (perfect play only) |
|---|---|---|---|
| Random bidder, Best against Pip | at most 45% | 26% | 72% |
| Random bidder, Best against Mara | at most 45% | 34% | 79% |
| Prize-matcher against Mara, Mistake level or worse | at least 35% | 52% (46% Missed chance, 2% Mistake, 4% Blunder) | 4% |
| Prize-matcher against Mara, games with every bid Best | none | 0 of 30 | 8 of 30 |
| Best reply to the rival's mix, bids graded Best | all | 100% against all five rivals, 30 of 30 games each | |

The third row counts by what the bid cost, not by its name. A strict prize-matcher's bids are nearly all sound against perfect play (89% Best there), so most of what they give away to Mara is named a Missed chance. Counting only the bids named Mistake or Blunder gives 6%.

In every cell the mixes of the review's replay equal the mixes the rival played during the match exactly (largest difference 0), Sable and Echo included.

## Reading the table

- **Perfect play can hardly tell bids apart.** On that measure a random bidder gets 72–82% Best and an equilibrium bidder 100% by construction. That is why the review said "Best" about almost everything.
- **How much a rival gives away shows in the equilibrium row.** Sound play that ignores the rival misses a Mistake's worth or more on 24% of bids against Pip, 31% against Juno and 44% against Mara, but only 6% against Sable and 8% against Echo.
- **The best reply is strong against the lower tiers** (it scores 100%, 88% and 97% against Pip, Juno and Mara, a win counting 1 and a draw 1/2) and less so against Sable (63%). Against Echo it scores 42%: Echo studies the earlier matches of the run, and a reply that is best for one round is not the best plan against a rival that learns. The grade measures one round, with best play assumed afterwards.
- **Sable and Echo punish a habit.** The two prize-matching styles win none of their 30 matches against either, and about half their bids are missed chances.

## Limits

- 30 matches a cell: the shares are good to a few points, the scores to about 10.
- The values of the next round assume best play by both sides from there on, so against a weak rival the true cost of a bid can differ from the number shown.
- Rounds 2–8 use the value network, where differences under about 1% are noise.
- A mix is what the rival's engine played, read from its internals. A player can learn a rival's tendencies but never sees the mix itself, so a Missed chance says a chance was there, not that it was easy to find.
- Only the 13-card standard game was calibrated. The variants use the same rule with their own tiers' mixes; a unit test covers a 7-card open-hand, ties-discard match.
