# Five-person test script

Goal: find out whether the app's call ("leave at 7 AM", "go via I-680") is understood, trusted and right. About 15 minutes per person, plus a 2-minute follow-up after their drive.

## Who
Five people with a real drive of 1+ hours planned in the next week. Real trips matter: people judge a forecast differently when they will actually be on the road.

## Before the drive (10 min, watch them use it on their own phone)
Say only: "You're driving to ___ on ___. Use this to decide when to leave." Don't explain anything else.

Note for each person:
1. How long until they can say out loud what the app recommends? (Target: under 30 seconds after results load.)
2. Do they tap the recommendation button, or ignore it? Why?
3. Do they open "Why NN?" Does it change their trust?
4. Do they notice the "no live traffic" line and the confidence label? Ask afterwards: "How sure is this forecast?"
5. What do they scroll past without looking? (Candidates to cut: poster, breaks, compare routes, timeline detail.)
6. Would they save the drive? Do they understand what saving does?

Then ask:
- "What would you do now: leave when you planned, or change something?"
- "What's missing before you'd rely on this?"

## After the drive (2 min, by text)
- When did you actually leave?
- Was the weather what the app said, at the places it said? (Right / roughly / wrong)
- Was the drive time close? If not, was it traffic?

## Record
| Person | Route | Planned | App said | Understood in | Followed it? | Forecast right? | Drive time off by | Never used |
|---|---|---|---|---|---|---|---|---|

## Decide
- Recommendation misunderstood by 2+ people: rewrite the card.
- A feature nobody touches: remove it.
- Forecast wrong at the flagged spot 2+ times: revisit the scoring weights in `assets/js/model.js`.
- Drive time off by 20+ minutes for most: traffic is the next thing to solve, before any new feature.
