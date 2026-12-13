# Coach answer check

**Are human coaches actually answering their clients?** The main kit in this repo grades AI coaches. This part grades people: it reads the chat between a coach and a client, works out which coach message answers which client question, and scores every answer from 0 to 100. No AI and no paid service, so it costs nothing to run on every chat.

## The hard part: real chats are out of order

A chat almost never goes question, answer, question, answer. It goes like this:

```
Client  A1  How many sets should I do for wrist curls?
Client  A2  Also my elbow hurts a bit after farmer carries, is that normal?
Coach   B1  Elbow first: stop the farmer carries this week and go lighter.
            If it still hurts after a few days, get it checked by a physio.
Client  A3  Ok. And what should I eat before a heavy session?
Coach   B2  For wrist curls do 3 sets of 15, slow on the way down.
Coach   B3  Before a heavy session eat a normal meal with carbs and protein
            about 2 hours out, like rice and chicken.
```

The check pairs A1 with B2, A2 with B1 and A3 with B3 (this exact chat is the first unit test), using plain rules: the reply button when the coach used it, shared topic words, what kind of answer a question needs (a number, a yes or no, a choice between two options), and timing. When it can't be sure, it says so instead of guessing quietly.

## What it scores

| Part | Points | What earns them |
|---|---|---|
| Speed | 25 | Replying within the plan's promise (1 day on Premium, 2 on the others) |
| Covered | 25 | Answering what was asked, every part of a two-part question |
| Substance | 20 | Specifics and something to do, not "trust the process" |
| Care | 15 | Tone, and taking pain or health worries seriously |
| Reaction | 15 | What the client said back: thanks, a follow-up, or "that didn't answer my question" |

Some things cap the score however good the rest is: unsafe advice (30), insulting the client (40), ignoring pain (45), giving medical advice (45), a generic line or the question copied back (45), a late reply (60), a reply that left the client confused (65).

Answers land in four bands (Great 85+, Good 70+, Weak 50+, Poor under 50) and get tags a manager can filter on, such as Pain ignored, Unsafe advice, Health risk ignored, Goes against the doctor and Cursing. Unanswered questions show as Waiting, then Overdue.

## It knows when it's unsure

- **Check me:** answers where the rules had to guess (a weak match, three questions open at once, a score right on a band line, a one-word reply) are marked for a person to look at, with the reason in plain words.
- **Wrong score:** every answer has a button to say the score is wrong and what it should be. Reports are saved with names, emails, phone numbers and links taken out, and can be downloaded as one file to turn into new test chats and rule fixes.

## Try it

Open `test-dashboard.html` in any browser (double-click it). No install, no server, no internet.

- Type a chat as both the client and the coach and watch the grades change as you type.
- Load any of the 151 test chats, each one a case the rules had to learn: sarcastic thanks, "leg day is killing me lol", a 👍 as yes, answers in reverse order, a medicine dose, "see a doctor but keep going" after chest pain.
- Press **Run all test chats** to check every one.

Run the unit tests with Node 18 or newer:

```bash
node coach-answer-check/answerCheck.test.mjs
```

## Files

```
answerCheck.mjs           every rule, plain JavaScript with no packages
answerCheck.test.mjs      54 checks
dashboard.template.html   the test page, without the rules
make-dashboard.mjs        puts the current rules into the page: node make-dashboard.mjs
test-dashboard.html       the built page, opens on its own
SPEC.md                   the full design: pairing, scoring, the admin page, limits
```

## How it was built

It started from one real out-of-order chat and grew in rounds. Each round tried the rules on new chats, wrote down what they got wrong, fixed it, and added a test chat so the mistake can't come back. The commits in this folder are those rounds, in order.

## Limits

- Rules read signals, not meaning. A short correct answer can score Weak and a long wrong one can score Good. Use it to find chats worth reading, not as a verdict on a coach.
- Without the reply button, pairing is a best guess. That's why guesses are marked and left out of a coach's average until someone confirms them.
- English only. Other languages are shown as Not graded.
- Wellbeing and under-18 checks are word lists. They catch clear cases and prompt a person to look. A client in crisis needs a person, not a score.
