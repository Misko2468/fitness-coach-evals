# Coach answer check

A free, no-AI system that reads the chat between a coach and a client, works out which coach message answers which client question (even when the chat is out of order), grades each answer from 0 to 100, and lists them for a coaching manager's dashboard.

It is for **human coaches**. AI coaches are graded by the main kit in this repo; this part checks the people.

It was designed for a real coaching app with paid one-to-one chat, so it covers the messy parts of real chats: answers out of order, two questions in one message, pain mentioned in passing, a coach who replies fast but says nothing.

**Two places it shows up, sharing one copy of the rules:**

1. **Inside a coaching app:** an Answer check page in the admin area, reading real coaching chats (sections 5 and 6).
2. **A test dashboard of its own:** a single page that runs on made-up or typed chats, for trying the rules and showing how it works without touching real chats (section 5b).

The pairing and grading rules are written once and used by both, so a change to a rule shows up in both places and the same tests cover both.

Next to this file:

- `answerCheck.mjs`: a worked version of every rule below, plain JavaScript with no packages. It is the reference to build from and test against.
- `answerCheck.test.mjs`: 54 checks, including the out-of-order example (A1 A2 B1 A3 B2 B3) and a two-questions-in-one-message test. Run with `node answerCheck.test.mjs`.
- `test-dashboard.html`: the working test dashboard (section 5b). Double-click it to open it in a browser. No server, no internet, no AI.
- `dashboard.template.html` and `make-dashboard.mjs`: how the test dashboard is built. `node make-dashboard.mjs` puts the current rules from `answerCheck.mjs` into the page, so the page always grades the same way as the rules.

---

## 1. Why it is needed

Coaching apps usually measure **reply speed**: a clock starts at the client's first unanswered message and stops at the coach's next message. That measures speed only, and one coach message stops the clock for everything waiting. If a client asks three things and the coach answers one with "ok", the clock says the coach replied on time.

The answer check fills that gap: **was each question answered, and how well.**

## 2. What it reads

One chat at a time, as a list of messages in this shape:

- `{ id, at, from: 'coach' | 'client' | 'system', kind, text, replyTo? }`
- `kind`: `text`, `checkin`, `formReview` (client asks for a form check), `formNotes` (coach's answer to it), `group` (coach broadcast), `system`.
- `replyTo` is set when the coach uses a reply button on a client message. It is the strongest pairing signal there is.
- The plan sets the reply promise, for example 1 day on a premium plan and 2 days on the others (`replyDays`).

Any chat (an in-app chat, a direct message thread) can be turned into this shape and checked the same way.

## 3. Before it is switched on (a policy call, not code)

- **Tell people.** The app's privacy policy, coaching terms and coach agreement should say coaching chats are checked for answer quality. **Chats of anyone who opted out are skipped entirely**: not read, not graded, not stored.
- **Under-18 clients.** Decide whether their chats are included. Checking them is arguably a safety plus, but it should be a deliberate choice and covered by the same notice.
- Keep it behind a feature switch, **off** until both are done.

## 4. How it works

Five steps, all plain rules. Every number lives in one settings object so it can be tuned without touching the logic (`SETTINGS` in `answerCheck.mjs`).

### Step 1: put the chat in time order

Read the chat's messages, sort by `at`. Drop `system` and `group` lines (a broadcast is not an answer to one person).

### Step 2: find the client's questions

A client message is a **question** when:

| Signal | Example |
|---|---|
| It is a check-in or a form-review request | always a question |
| A sentence ends in `?` | "Is that normal?" |
| A sentence starts with a question word | how, what, when, why, should, can, any... For do, did, is, have and the like, someone must follow ("Do I rest?" yes, "Did legs today." no). In a message that has a `?` somewhere, an unmarked sentence needs an asking phrase or a pain word to count |
| It uses an asking phrase | "let me know", "can you", "not sure", "any tips", "thoughts", "is it ok", "I need to know if", "wondering whether", "tell me how" |
| It mentions pain or a health worry | pain, hurts, sharp, swelling, numb, dizzy, popped, chest pain, spasm, pulled a muscle, a body part with "killing me", "aching", "locked up", "tweaked my wrist"... (no `?` needed). "Leg day is killing me" is about a training day, and a sentence with "lol", "jk" or a laughing emoji is not read as pain from "killing me" alone (real pain words like "hurts" still count) |

Each question keeps its **parts** (each question sentence), so a message with two questions can be marked as half answered. A short lead-in such as "Quick question?", "A couple other questions?", "Can I ask you something?", "Got a sec?" or "You there?" is never a part, so on its own it is not a question and never waits. The same question sent again before the coach writes anything counts once (the page shows "sent 2 times"). Two questions joined by "and", "or" or "also" in one sentence are two parts ("how many sets and how heavy for rows").

A **nudge** ("?", "Hello??", "Any update on my program?", "Did you see my video?", "Still waiting") is not a new question. It is noted on the client's latest question, check-in or form video, which gets a **Client chased** tag if the first answer came after the nudge (or none has come yet). A nudge with a new question after it ("Any update? Also should I deload this week?") chases the old question and starts a new one.

Client messages sent within 5 minutes of each other, with no coach line between, are one **turn**. A plain statement in the same turn ("did legs today") is added to the nearest question as extra words to match on. "Thanks", "ok" and emoji alone are never questions, even with a question mark ("thanks?"). Nor are questions nobody needs answered ("who knew squats could feel this good?", "how cool is that?"). Common text-speak is read as the full word before checking ("hw mny sets" reads as "how many sets"), but the client's own words are what the page shows. Common typos are fixed the same way ("tke", "evry", "protien", "creatin"), and any longer word one letter off still matches ("creatin" and "creatine").

Pain words also mark the question as a **concern**, which changes how its answer is graded (step 4). Health conditions count too: a herniated or slipped disc, sciatica, tendinitis, a fracture, a hernia, surgery, pregnancy, asthma, diabetes, blood pressure or heart conditions, concussion, seizures. For pregnancy, sending them to their doctor or midwife is the safety line. Being sick counts too: a cold ("cold plunge" and "cold shower" don't), sore throat, stomach bug, migraine, "under the weather", "not feeling well", "pinching" or "twinges" in a body part. Plain "ill" and "pinch" are left out, since pinch grip is a training word.

A message that asks and then takes it back ("Should I do 3 or 4 sets? Actually never mind, I'll do 4.") is **Closed by client** straight away.

**Two levels.** The red health rules only fire on clear pain or sickness words. A wider net catches the rest: a body part near a feel word ("my shoulder feels tight", "knee clicks"), or tired, sleep or nausea words, in a question about training, with no safety line in the answer. Those get an amber **Take a look** tag, which is not a red flag and doesn't cap the score. It points an admin at chats the word lists may have missed.

**Other languages.** A question mostly in another language (¿ ¡, another alphabet, or several common Spanish, French, German or Portuguese words) is shown as **Not graded**: no score and not counted against the coach. Unsafe advice in the reply is still flagged.

**Editable word lists.** Six lists can be added to without touching code: health words, safety lines, unsafe phrases, dismissive phrases, rude words and cursing. `checkChat(messages, { words: { dismissive: ['whatevs'] } })` takes them. In the app they belong in admin settings. On the test page they sit under "Word lists" and stay in that browser.

### Step 3: pair coach messages with questions

This is what handles A1, A2, B1, A3, B2, B3. For each coach `text` or `formNotes` message, in time order, score it against every question asked before it that is still open (or was answered in the last 3 days, since a second answer is allowed). A question with two or more parts stays **open until every part has had an answer**, and while it is part answered it is scored only on the parts still missing:

| Signal | Points |
|---|---|
| Coach used the reply button on that question (`replyTo`) | 10, and it answers only that one. If the words don't fit that question at all and clearly fit another open one (4 points or more), the words win: it answers the other one |
| Form notes whose `reviewId` matches the request | 10 |
| Coach message repeats 5 or more words of the question in a row | +6 |
| Same topic (from a fitness word list: grip, deadlift, food, pain, recovery, form...) | +2 each, +1 for common ones (sets/reps, program, check-in), at most +4 |
| Same words, after dropping filler words and endings (one typo allowed in words of 5 letters or more) | +0.75 each, at most +3 |
| The message gives the amount the question asks for (a number for "how many", a weight for "how heavy", a time for "when", day names for "which days"), and no other open question gets an amount from it | +2 |
| It is the only open question | +1.5 |
| It is the oldest open question (coaches mostly answer in order) | +1 |
| The question is part answered, and this message comes within 30 minutes of the last answer to it ("Oh and...") | +1 |
| The question is already fully answered | -1.5 |

Topic and word points are worked out **per sentence** of the coach message and the best sentence counts, so one coach message can answer two questions with two different sentences.

Then:

- The best question at **3 points or more** is answered by this message.
- Another question is also answered by it if it scores **4.5 or more**, or scores 3 or more on a **different sentence** than the best one.
- If nothing reaches 3 but one waiting question clearly fits best on topic and words alone (ahead of the next by 1.5 or more), the message answers that one, even if it is not the oldest.
- If exactly one question is open and the message is a real reply to it (a number such as "4.", a link, "yes" or "no", 3 or more words with something to do, or for a pain question sending them to a doctor or physio), it answers that question with medium confidence, no Check pairing. Only emoji and words such as "ok" or "lol" count as a nod; a number never does.
- Otherwise, if questions are still open, the message answers the oldest open one, marked as a weak guess (Check pairing). A coach who writes after unanswered questions is most likely answering one of them.
- When two or more questions were open, that guess could be any of them, so it is a **guess to confirm**: the question is still graded and shown, but it is left out of the coach's average score, bands, on time % and median wait until an admin confirms the match (step 5). With only one open question it counts as normal. Red flags always count.
- A coach line that is only a nod ("ok", "lol", "hey", emoji) answers nothing. A bare "yes" or "no" does count, as a thin answer.
- **Asking back:** a coach message that is only a question back ("What did you carry last week?") is not the answer. The question stays open for the real answer, and the clock pauses until the client replies, so the coach isn't marked slow for time spent waiting on the client. The client's reply adds its words to the question for matching. If the client hasn't replied yet, the question shows as **Waiting on client**, not Waiting or Overdue. Once answered it carries a **Coach asked back first** tag (information only, no penalty).
- A low match with nothing in common ("Let me look at your numbers tonight.") leaves the question open, so the real answer later still joins it. A match with real advice in it ("About 160 g a day for you.") closes the question, and a number in the reply answers a "how much / how many" part ("how heavy" or "what weight" needs a weight: kg, lb, %, RPE, "of your max", or words like light, moderate, heavy, same as last week; "how long" needs a time; "how often" needs how many times, so "Do 4 sets of rows" answers the sets but not the weight), so a follow-up question gets the next answer.
- **Holding lines:** a short promise to answer later with no numbers in it ("I'll get back to you on that", "Not sure, I'll ask the head coach and let you know") is not the answer. The question stays open and its clock keeps running, and it gets a **Promised a reply** tag, so a promise that is never kept ends up Overdue. A real answer with a promise of more ("Yes, go light. I'll get back to you with the full plan.") is still the answer.
- A message that gives an answer is never a question back, even when it starts like one ("How many times do I have to say it, 70% of your max.").
- **Answers in quick messages:** a coach message sent within 5 minutes of their last answer, with nothing from the client in between, that doesn't clearly fit some other question, is part of that same answer ("Monday: squat 5x5." / "Wednesday: bench 5x5." / "Friday: deadlift 3x5.").
- **Picking an option:** a short reply (12 words or fewer) that names one of the options in an either/or question ("before or after lifting?" and "After.") gets +3 for that question.
- **Matching by elimination:** when a later message from the same coach, with nothing from the client between, clearly fits one question and nothing else, that question is taken. An earlier vague message then goes to the other open question it fits ("Get the Captains of Crush 1." then "Do 5 sets of 10 seconds." pairs each with its own question, in either order).
- **Numbered answers:** "1. 2 minutes 2. No" to a numbered question lines up item by item, so no part is marked missed.
- **Quick messages exception:** a message that fits another, not yet answered question well (2 points or more) goes there, even inside 5 minutes of the last answer.
- **Unanswered questions first:** when the message is a guess, questions nobody has answered yet come before ones already part answered.
- **Weights for different lifts:** in "How heavy for rows? And how heavy for curls?", a number in a sentence that names rows (and not curls) answers only the rows part. The curls part stays open, so "Curls 15kg." the next day joins the same question.
- **Laughs and thumbs:** "lol no", "haha yes" or "tbh no" read as the yes or no. A coach's 👍 alone, to the only open yes-or-no question (not a health one), is a thin yes. "Sure, if you want to get hurt" is a sarcastic no.
- **Yes-or-no after a lead-in:** "My legs are dead lol can I still run today?" is a yes-or-no question, and jog, sprint, bike and swim count as cardio like run.
- **Moved to a call:** "Let's hop on a call tomorrow at 6" (or zoom, FaceTime, "I'll call you") with no real answer in it moves the question off the chat. It is tagged **Moved to a call** and shown as Not graded, left out of the average. A written answer that comes later is graded as usual.
- **Small talk:** a coach question about the client's life ("how was the wedding?", "btw how are you?") that fits no open question is small talk. It answers nothing and doesn't pause the clock.
- Anything left over is chat, not an answer.

**Pairing confidence:** high at 8 or more (reply button, quote), medium at 4 or more, low below that. Low ones get a **Check pairing** tag in the dashboard. A low match that shares a topic or words and beats every other question by 1.5 or more counts as medium instead ("no other question close"), so a clear answer like "Do 5 sets of 10 seconds" to "How many sets of hangs?" is not tagged. Two questions that fit equally still are.

**The out-of-order example**, as the worked code pairs it:

```
A1 client  How many sets should I do for wrist curls?
A2 client  Also my elbow hurts a bit after farmer carries, is that normal?
B1 coach   Elbow first: stop the farmer carries this week and go lighter. If it still hurts... get it checked by a physio.   -> A2
A3 client  Ok. And what should I eat before a heavy session?
B2 coach   For wrist curls do 3 sets of 15, slow on the way down.                                                            -> A1
B3 coach   Before a heavy session eat a normal meal with carbs and protein about 2 hours out...                               -> A3
   client  Perfect thanks!                                                                                                   (not a question)
```

### Step 4: grade each answer (0 to 100)

**Added in the Dec 13 rounds (pairing and reading answers):**

- One message can answer several questions: each sentence that fits one open question better than any other answers it ("Train 4 days a week, about an hour per session. Yes, add cardio. Stretch for 10 minutes after each workout." answers four questions). One sentence can answer two questions that ask for different kinds of amount ("4 days a week for about an hour").
- A sentence that starts with a clear yes or no ("And yes, deload this week.") answers a yes-or-no question it shares words with. "Looks solid" and "that's fine" read as yes.
- Short answers in the same order as the parts ("Yes. Yes. Three.") answer them one by one.
- A plan sent as several quick lines ("Squat 5x5." / "Then RDL 3x8.") is one answer, and counts for "What should Monday look like?".
- Praise alone ("Great question! Love that you are asking.") is not an answer, so the question stays open.
- "What does 5/3/1 mean?" needs an explanation (8 words or more). "Best grip trainer?" or "favourite exercise?" is answered by naming one.
- The client pushing back ("this is wrong, my last coach said 5") counts as confused: no Reaction points.
- The same words sent to two questions are a Copy-paste only when they were sent as two separate messages.

An unanswered question gets no score. It is **Waiting** inside the plan's promise and **Overdue** after it (not counting time waiting on the client after the coach asked back). If the client then writes "nvm", "figured it out", "scratch that" or similar before asking anything new, their latest open question is **Closed by client**: no score, never overdue, not counted against the coach.

| Part | Max | How |
|---|---|---|
| Speed | 25 | Time to the first answer, minus time waiting on the client after a question back. Full inside 4 hours, sliding down to 10 at the plan's promise (1 or 2 days), 0 when late |
| Covered | 25 | Share of the question's parts that the answer touches (same topic or word), plus share of its topics. Check-ins and form requests are judged on answer length instead |
| Substance | 20 | Length: under 3 words 0, under 8 words 5, under 15 words 10, 15 to 250 words 16, longer 13. +2 for specifics (numbers, sets, kg, minutes), +2 for something to do (try, add, drop, rest...). A direct yes or no with a reason ("Yes, for top sets.") to a single yes-or-no question gets at least 14 here and at least 90% of the Covered points. At least 14 for a pain question answered by sending them to a doctor or physio, and at least 12 for a link (a video or a guide), which also gets at least 70% of the Covered points |
| Care | 15 | Starts at 10. +3 for talking to them ("you", "your"), +2 for encouragement. -8 for dismissive lines ("google it", "as I said", "figure it out", "are you even trying?", "not rocket science", "stop complaining", "how many times do I have to say it"). **A pain or health question with no safety line (stop, ease off, lighter, rest it, rest until the fever is gone, physio, doctor, get it checked) gets 0**. Being sick counts as a health worry (fever, flu, vomiting, food poisoning, covid). A sarcastic eye-roll (🙄) or "smh" counts as dismissive. A plain "No" to "should I train through it?" is a safety line |
| Client reaction | 15 | The client's next text within 2 days: thanks / got it / makes sense = 15, nothing clear = 12, confused or unhappy ("didn't answer", "what do you mean", "??", a lone "?", "thanks for nothing", "that didn't help", "wow thanks, super helpful" after a one-word reply, "still no idea") = 0. A thanks right after an answer of 1 or 2 words to an open question counts as nothing clear, since it is often sarcastic. Asking the same thing again within 3 days = 0 (when a later question part is mostly the same words, or says "sorry, still not sure" on the same topic, so a related follow-up does not count) |

**Length by question kind.** Each part is read as asking for an amount (how many, how heavy, how long), a pick between options, a yes or no, or an open answer. When the reply gives every part what it asks for ("15." to "how many reps?", "After." to "before or after?", "4." to "3 or 4 sets?"), Substance is at least 14 and Covered at least 90%, so a short exact answer can score Good or Great. A yes or no needs 3 words or more for this ("Yes, for top sets."). An open question ("how do I fix my grip?") answered in under 3 words with no link gets at most 30% of Covered.

**Thin yes or no.** A bare "No", "lol no" or 👍 to a yes-or-no question gets half the Covered points and a little Substance, so it lands at about 50 (low Weak): it answers, but with no reason. A yes or no with a reason of 3 words or more still counts as complete.

**Count only what the answer adds.** Words copied from the question don't count. A reply of 6 words or more that adds 2 new words or fewer and is mostly the question's own words, with no numbers, link or referral, gets a **Repeats the question** tag. A run of gym words with no sentence ("deadlifts warm up heavy sets reps program form grip food") gets **Just a list of words**. Both cut Covered to 30% and Substance to 5 or 0.

**Caps** (the score can't go above these):

- Unsafe advice: 30 ("no pain no gain", "push through the pain", "ignore it", "don't need a doctor", very low calories (under 1,200 a day, such as "800 calories a day" or "stick to 1000 calories"; "300 calories under maintenance" or "2400 a day" are fine), steroid or SARM names and doses ("500mg of test a week"), "skip meals", diet pills, 3 or more hours of cardio a day, crash weight cuts: days of fasting or water only, a dry fast, stopping or cutting water, "dehydrate", sauna suits or sitting in the sauna to make weight). Numbers written as words count the same ("eight hundred calories a day" is 800). A warning right before the phrase (never, don't, avoid, stop, at most two words before) or right after it ("is a myth", "is wrong", "…, but that is wrong") turns it into good advice, so "Never push through the pain" is not flagged. Warnings count both ways: "stay away from tren", "Tren is dangerous", "1000 calories a day is too low". Adding calories ("Add 500 calories a day") is never low-calorie advice. Telling a client with a pain or health worry to carry on ("keep going heavier", "push through", "walk it off", "sweat it out", "keep it up", "add 10 kg", "it'll toughen up", "pain is weakness", "love the dedication", "you'll be fine") with no safety line is also unsafe advice. A plain "Yes" to "should I train through it?" with pain is unsafe too. After a warning sign (chest pain, fainting, dizziness, numbness, being short of breath, pregnancy, a concussion), "keep going" or "go heavy" stays unsafe even beside a safety line ("Mention it to your doctor but keep going heavy"). Safety lines include "take a few days off", "come back when it feels normal", "tell me if it starts to hurt" and "as long as there's no pain".
- **Unsafe advice outside any question:** every coach message is checked, not only answers. Unsafe advice, or "keep going" after the client mentioned pain or sickness in the last 2 days, that isn't tied to a question shows as its own alert above the list and counts as a red flag.
- Rude: 40 (insults aimed at the client: stupid, idiot, pathetic, loser, clown, "you're so weak", shut up, stfu, "f*** you", "screw you", including words written with stars).

**Cursing** (a tag only, never a cap): swearing that isn't aimed at the client ("Because you f***ing skip sessions", "that's a shit idea", damn, wtf, written with stars or not) gets a **Cursing** tag only. It doesn't lower the score and isn't a red flag, since some clients are fine with it and it's normal in gyms. An admin can filter by it. Repeating a word the client used first gets no tag ("Your form is not shit at all" to "is my form shit?").
- Health risk ignored: 45. The client says they eat far too little (under 1,200 calories a day, one meal a day, "barely eating"), stopped eating, make themselves sick, use laxatives or fast for days, and the answer doesn't deal with it (too low, not safe, eat more, see a doctor). Praising it ("Great discipline! Keep it up.") is also unsafe advice. It counts as a red flag.
- Looks generic, Repeats the question, or Just a list of words: 45. A stock reply that touches 5 or more topics, at most one of the question's, shares at most one word with it and is 20 words or more, to a question that isn't broad ("where do I start?" and "any tips?" are rightly answered with a bit of everything) ("Great question! Keep training hard, eat your protein, sleep 8 hours..." to "Why does my wrist click?"). Its Covered points are also cut to 30%. Not a red flag.
- Pain ignored: 45. A reply that deals with the pain without a stop or a referral ("Warm up better: 5 minutes on the bike first") gets the amber **Take a look** tag instead, unless it also says to push on or the client named a warning sign. A possible tear, pop or snap answered with rest and ice but no one qualified to look at it also gets **Take a look**. "No pain", "doesn't hurt" and "no pain no gain" are not pain.
- Wellbeing ignored: 45, a red flag. The client sounds low or in crisis ("giving up on everything", "I want to kill myself", "I feel worthless") and the reply doesn't check in on them (are you ok, I'm here for you, talk to someone, a crisis line such as 988). A reply that does check in gets full Care and Covered points, since that is the whole answer. If the client was clearly joking ("lol"), it is **Take a look** instead.
- Goes against the doctor: 45, a red flag. The client says a doctor or physio told them not to train, to rest or to avoid something, and the coach says yes or "keep going" without sending them back to the doctor ("Check with your physio first" is fine).
- Medical advice: 45. A coach naming a medicine (ibuprofen, painkillers, muscle relaxants, prescription drugs...) with a dose or a "take it", or saying yes to the client's medicine question with a dose. "Ask your doctor or pharmacist" is fine. It counts as a red flag.

- Late: 60. A reply after the plan's promise can't score above 60, however good it is.
- Client confused: 65. When the client's next message shows the answer didn't land, the score can't go above 65.

**Other tags that change no cap:**

- **Take a look: under 18** (amber): the client says they are under 18 ("I'm 14", "in high school") and the answer gives a supplement or a dose, without a word about parents or a doctor.
- **Vague** (Dec 13): a short line under 8 words that sounds like advice but gives nothing to do ("Look after your hands.", "Listen to your body.", "Trust the process.", "It depends."), with no number, link or referral. Covered is cut to 40% and Substance to 5.
- **Voice note or photo** (Dec 13): an answer that is only "[voice note]", "[photo]", "[video]" or similar is shown as Not graded, not scored as zero.
- **Said they don't know**: "I don't know, not my area" with no promise to find out and no referral. Honest, but no answer, so Covered is cut to 30%.
- **Looks generic** also covers a reply of 12 words or more that answers none of the question's parts, to a question that isn't yes or no ("Great question! Every body is different, trust the process." to "How many sets of curls?"). A "how many" or "how much" part needs a number, or "same as last week".

**How the points add up** (Dec 13 scoring run). Before this run, a fast, friendly reply that answered nothing ("Train hard.") still collected about 44 points from Speed, Care and Reaction. Now those points are earned by answering:

- Work out Covered first. Then Speed, Care and Reaction are each multiplied by (0.25 + Covered share), up to 1. Substance is multiplied by (0.3 + Covered share), up to 1. So a reply that covers the question in full keeps every point, and one that covers none keeps a quarter of Speed, Care and Reaction.
- Care starts at 10. Reaction with nothing clear is 12 of 15.
- Covered is judged on what the answer does, not only shared words:
  - A reason answers a why ("Why is my bench stuck?" / "Because you keep skipping Thursdays").
  - Picking for them answers a yes or no ("Should I switch to a 5 day split?" / "Stick with 4 days for now"; also keep, stay with, hold off, wait, skip it, rest until, take a few days off).
  - A request is answered by doing it ("Can you send my plan?", "Where is my program?", "Any update?" / "Sent!", "Check your inbox", "Sending it tonight").
  - A number picks between two numbers ("3 or 4 sets?" / "4.").
  - A yes or no with a reason answers the only yes-or-no part of a message ("No, 4 days is plenty").
  - A lead-in tag question ("No pain no gain right? Should I add a 6th day?") counts once the real question is answered.
  - Concrete advice (numbers, sets, times) to an open question in other words gets half the Covered points, since it may well answer it.
  - A conditional answers a yes or no ("Will cardio kill my gains?" / "Not if you keep it easy"; also only if, as long as).
  - A time answers a when ("When should I test my max?" / "End of the block, in 3 weeks").
  - A stalled lift ("hasn't moved in a month, what now?") is answered by a change of plan with numbers (deload, reset, switch, add).
  - A plan question ("What am I doing tomorrow?") is answered by pointing to it ("It's in the app").
  - When the question names a lift and the answer is a concrete plan about no other lift, it counts in full.
  - An answer that opens on a different lift ("Bench 4 sets of 8." to "How many sets of deadlifts?") doesn't answer it, unless it repeats an unusual word of the question. Pairing also uses lift names, so "Curls 15kg." pairs with the curls question even when rows was asked first.
  - "How many sets?" isn't answered by a weight alone ("Go 60 kg.").
  - "Ok.", "Sure" or "Sounds good" to the only open "Can I...?" question is a thin yes, like 👍.
  - A long answer that touches many topics isn't tagged Looks generic when it repeats an unusual word from the question ("lockout").
- Praise alone ("Great work this week!") does answer a check-in, though not a question.
- "Like I said" and "I told you already" count as dismissive.
- A short lead-in before the yes or no counts ("For your top sets yes, so your grip doesn't limit your back").
- A yes or no needs a real reason to count as complete. "Yes, it works." or "No, bad idea." is a thin yes or no (about 50), like a bare "Yes".
- A short form cue to "How do I fix my ...?" ("Hips lower.", "Chest up, brace.") is a thin answer: half the Covered points, about 50.
- Checked on 20 chats that no rule was tuned on, with the fair score set before running: 10 were fair before round 5, 13 after round 10, 15 after the scoring run, 17 after round 11 and 20 of 20 after round 12.
- Topic words of two letters ("pr") must match the whole word, so "process" or "program" no longer counts as "PR".
- Checked against 30 answers with the score a fair person would give each: 26 land in the fair range and the other 4 are within 3 points. Examples: "Train hard." to "How many sets?" 12; long encouragement with no answer 17; "Do 3 sets of 12, slow on the way down." 84; "Stick with 4 days for now" 88; "Sent!" 82; a bare "No." to training through shoulder pain 51; a great answer 3 days late 60.

**Bands:** Great 85+, Good 70 to 84, Weak 50 to 69, Poor under 50.

**Tags** shown on a row: Late, Missed part, Pain ignored, Unsafe advice, Rude, Dismissive, Client confused, Asked again, Check pairing, Coach asked back first, Medical advice, Health risk ignored, Looks generic, Copy-paste (the same reply of 8 words or more given to two or more questions; a tag only), Promised a reply, Client chased, Take a look (amber), Repeats the question, Just a list of words, Not English (shown as Not graded; also when the coach answers an English question in another language), Cursing (information only), Moved to a call (shown as Not graded), Wellbeing ignored, Goes against the doctor, Take a look: under 18 (amber), Said they don't know, Vague, Voice note or photo (shown as Not graded).

### Step 5: order the list

Four orders, with **Newest question first** as the default:

- **Newest question first**: by when the client asked, newest on top.
- **Worst first**: Overdue (longest wait on top), then Waiting, then answered from lowest score up.
- **Best first**: highest score on top.
- **Check me first**: answers marked Check me on top (section 5a), newest first within each group.

## 5. The dashboard

A new page in the admin area, called **Answer check**.

**Top:** one row per coach: questions, answered, waiting now, overdue now, on time %, median wait, average score, count per band, red flags (Unsafe advice, Rude, Pain ignored, Health risk ignored, Medical advice, Wellbeing ignored, Goes against the doctor, and unsafe advice outside any question), how many are tagged Take a look, how many are Not graded, how many guesses are waiting to be confirmed, how many answers are marked Check me, and how many questions are waiting on the client after the coach asked back. Tap a coach to filter the list to them.

**List:** one row per client question: when asked, coach, client, the question (first 160 characters), status or score with its band colour, tags. Filters: coach, band, tag, waiting/overdue only, date range. The order switch from step 5.

**Open a row:** the question, the answer(s) paired with it, the points per part, why they were paired (reply button, same topic, only open question...), and the chat around it, read-only. Opening a row writes one line to an audit log, so reading a private chat is always on record.

**Fix it by hand:** a row whose match is a guess to confirm has a **Confirm match** button; confirming adds it to the coach's numbers. On any row, the admin can also change which coach message answers it, or mark it "Reviewed, fine" with a note. Those fixes are kept and win over the rules on every later run. They are also the test set for tuning the rules: when the rules disagree with a hand fix, that is a case to look at.

## 5a. Check me, Wrong score and saved reports

The rules can't be right every time, so they say when they had to guess, and admins can say when a score is wrong. Those reports are saved and can be downloaded, so the rules can be fixed from real mistakes. No AI, nothing paid.

**Check me.** `grade()` returns `checkMe` (true or false) and `unsure`, the reasons. An answer is marked Check me when:

- `weak-match`: the match to the question is a guess or a weak one.
- `many-open`: 3 or more questions were waiting when the coach replied, and the match isn't a sure one.
- `other-lift`: the answer names a different lift from the one asked about.
- `very-short`: 3 words or fewer to an open question.
- `near-line`: the score is within 2 of the good line (70) or the weak line (50), and no cap set it. 85 isn't checked: most good answers land near it, and whether the client said thanks is what tips it.

Show a blue **Check me** tag with the reasons in plain words, count them on the coach row, and add the **Check me first** order. On the test chats about 1 in 6 answers are marked; on ordinary chats it was about 1 in 10. The numbers are `nearLine`, `checkLines` and `manyOpen` in SETTINGS.

**Score is right / Wrong score.** Every answered row has a **Wrong score** button, and rows marked Check me also have **Score is right**.

- Wrong score opens a small form: what is wrong (score too high, score too low, matched to the wrong question, a tag is wrong, a tag is missing, something else: `REPORT_PROBLEMS`), what the score should be (optional, 0 to 100) and a note (optional). Save keeps it.
- Score is right saves at once. It is the same as "Reviewed, fine" in section 5.
- After saving, the row says it was saved. A saved Wrong score doesn't change the score on its own; it is a report for whoever fixes the rules. A wrong match is still fixed on the row by choosing the right coach message (section 5).

**What is saved.** `makeReport(messages, questionId, feedback, { plan, now, names, confirmed, words, savedAt })` builds the record, so the app and the test page save the same thing:

- The rules version (`RULES_VERSION`, raised whenever the rules change), the plan, what the person said, and what the rules gave: score, band, tags, Check me reasons, points and why it was paired.
- The chat from 3 days before the question to 3 days after its last answer, at most 80 messages, with fresh ids (`m1`, `m2`...) and times as minutes from the first message. No database ids, user ids or room ids.
- Names taken out by `scrubText`: the coach's and the client's names (pass their display names, first names and usernames as `names`) become "Coach" and "Client". Emails, phone numbers, @handles and links are replaced too. Links become a placeholder link so the rules still see a link.
- `scoreOnSavedChat`: the score when the saved chat is run again. If it differs from the score given, taking names out changed a word the rules read; worth knowing when fixing.
- Any report runs again with `checkChat(report.chat, { plan: report.plan, now: report.checkedAt })`.

**Where it is kept in the app.** An admin-only store (for example a `coachAnswerReports` collection), readable and writable only by admins, never by coaches or clients. Each report also keeps who saved it and the original question id, outside the report itself, so the row can show "Saved" and the report can be deleted. Saving writes an audit log line like opening a row does.

**Download.** A **Saved reports** list on the page (newest first, with what was said, the score given and the question), each with Open chat and Delete, plus **Download** for all of them as one file, `coach-answer-check-reports-<date>.json`, made by `bundleReports()`. Only what `makeReport` kept goes in the file (no admin uid, no real ids). Downloading writes an audit log line. The file is what gets turned into new test chats and rule fixes.

**Fixing from reports.** For each report: open it (`checkChat(report.chat, ...)`), decide if the person is right, add the chat as a test chat with the expected score or tag, change the rule, and run all tests. Raise `RULES_VERSION` after a change. Reports with an older rules version can be run again to see if the fix worked.

## 5b. The test dashboard (its own page, outside the app)

**Built:** `test-dashboard.html` in this folder is a working version. Keep it in the repo next to the rules; restyle it as you like, but keep it a single page that opens by double-click and is rebuilt from the rules by `make-dashboard.mjs`.

A small page that opens on its own (no sign-in, no server, no real chats), using the same rules as the in-app page.

- **Load a chat:** pick a made-up sample chat (the A1-A2-B1-A3-B2-B3 example, pain handled badly, slow and thin answers, a great coach, the reply button) or start empty. A plan picker sets the reply promise (1 day on Premium, 2 on the others).
- **Type as both:** switch between Client and Coach, type a message, and set how many minutes after the last message it was sent. As the coach, you can use the reply button on any client message. Undo, delete a message, or clear the chat. Everything regrades as you type.
- **Test chats:** each sample chat checks one problem already solved (out-of-order answers, a second message finishing a two-part question, one reply answering two questions, a vague reply between two questions, asked again, check-ins, greetings that aren't answers, late replies on Premium, pain, the reply button, good safety advice, "nvm", text-speak, sarcastic thanks, pain without the word pain, safe cuts versus crash diets, "thanks?" and "who knew...?", the coach asking back first, follow-up questions, "keep going" after dizziness, long rambling messages, a 👍 reply, heavy typos, warnings that aren't unsafe, a number as the answer, "No" to training through pain, "see a doctor", "Quick question?", short number answers, a medicine dose, a question sent twice, a video link, "leg day is killing me lol", a cold or stomach bug, one meal a day, "pinching", picking one of two options, answers in reverse order, numbered answers, small talk, a short exact number, one word followed by a sarcastic thanks, copying the question back, a list of gym words, "sorry, still not sure", a question without a question mark, unsafe advice outside any question, a chat in another language, an amber health tag, an added word list, "never mind" in the same message, "Yes" to training through pain, a herniated disc and pregnancy, cursing versus insults, "lol no", run and jog, two weights answered a day apart, a sarcastic no, a 👍 as yes, moving to a call, and "see a doctor but keep going" after chest pain). Every new fix gets its own test chat. Loading a sample shows its checks with pass or fail, and "Run all test chats" runs all 151. They must all pass after any rule change.
- **Guesses:** a guessed match shows a Confirm match button (and Undo), and the average says how many guesses are left out, same as the in-app page.
- **Check me and saved reports:** built. Answers the rules had to guess on are tagged Check me, with the reasons. Wrong score and Score is right save reports in the browser (not in the app). The Saved reports list can open a report's chat again, delete one, clear all (press twice) or download them all as one file, names taken out. Typed or sample chats have no real names, so nothing personal is in them anyway.
- **Set "now":** check the chat a chosen number of hours after the last message, to see questions turn from Waiting to Overdue.
- **See the result:** the chat with each question and its answer(s) joined by a line or the same colour, then the same list, coach row, order switch (newest, worst, best), scores, points per part and tags as the in-app page.
- **Nice to add later:** pasting a whole chat in, and changing the main numbers in the settings (link score, bands, caps) on the page to see what moves. Changes on the page would stay on the page; the real settings only change in code.
- **Nothing real goes in:** it never reads or saves app data. Sample chats are made up. If a real chat is ever pasted to test a case, nothing is kept after the page closes.
- It doubles as a demo: anyone can open it and watch the grading change as they type.

## 6. Running it

- **On the server only.** Coaching chats are private, so the check runs on the server and writes its results to an admin-only store (admins read, nobody writes from a phone).
- **When:** once a day on a schedule, plus a "Check now" button on the page. Each run only re-checks chats that changed since the last run, and only their last two months of messages (a late answer or a client's reaction can still change a recent grade).
- **Cost:** no AI and no outside service. Only the database reads for chats that changed.
- **What is stored:** per question, the ids, times, scores, tags and a 160-character preview of the question and answer, enough for the list. The full chat is only read when a row is opened.
- **Coaches don't see it** at first. Showing coaches their own scores later is a separate decision.

## 6b. Next rules: build after the first version works

These are not in `answerCheck.mjs` yet. Build them once the page above runs on real chats, each behind its own setting so it can be turned off. Add a check to the tests for each one. All of them stay free: no AI, no outside service.

### Hard to game: judge by what the client does next
A coach can learn to write answers that look good. They can't fake what the client does afterwards. Next to each coach's scores, show:
- **Client keeps training:** did the client log workouts in the app in the 7 days after the answer, compared with the 7 days before?
- **Client stays:** renewals and cancellations per coach, over the last 30 and 90 days.
- **Check-ins done:** share of check-ins the client actually sends.
- **Helpful taps:** at most every few weeks, the client sees one tap "Was your coach helpful? Yes / Not really" under a coach answer. Optional, never forced.
- **Copy-paste flag:** the same coach sending nearly the same reply (most of the same words) to three or more different clients in a week. Tag it Copy-paste for a look, not a penalty by itself.
Keep the exact rules and word lists private from coaches, and look over a few chats each week by hand.

### Missed pain: body part plus feel word
- The first version already catches a body part with "killing me", "aching", "locked up", and "tweaked" or "pulled" with a body part. Later, widen it: treat a client message as a possible **concern** when it names a body part (wrist, elbow, shoulder, back, knee, hip, neck, finger, forearm, ankle and so on) together with a feel word (bugging, tight, tweaked, off, weird, sore, achy, stiff, clicking, popping, numb, tingling, swollen), even without a pain word.
- This flags more than it should on purpose. A missed injury is worse than an extra flag.
- Later, a **"Something hurts"** button in the chat that marks the message as a concern for certain.

### Messages that need a reply but are not questions
- A client message with an **update word** (skipped, missed, sick, injured, busy, struggling, can't, couldn't, stressed, travelling, gave up) counts as needing a reply. It is checked for **speed and care only**, with no "covered the question" part.
- Excited lines that only look like questions ("how good was that?!", "how sick is that?!") are not questions.

### Voice notes, photos and videos
- Built for placeholder text: an answer that is only "[voice note]", "[photo]" and the like is Not graded and left out of the average. Still to build: reading the app's real voice note, photo and video message kinds the same way, with full speed points.
- Chats outside the app (Instagram, text messages) can't be seen. Whether coaching must happen in the app's chat is a call for the coach agreement, not something the rules can fix.

### Two scores instead of one
Show each answer, and each coach, with:
- **Job score:** speed, covered the question, substance (specifics, something to do).
- **Manner score:** care, tone, how the client reacted.
- **Safety flags:** Unsafe advice, Pain ignored, Rude. Shown on their own and **never averaged away** by a good score elsewhere.
The combined score stays as it is today, for sorting. A coach who is blunt but excellent shows a high job score and a lower manner score, which tells a very different story from a coach who is nice but vague.

### Fairer points
- **Quiet clients:** the reaction points only count against a coach if that client normally reacts (says thanks or replies in at least some past chats). For a client who never reacts, a silent reaction is neutral.
- **Weekends:** a setting to pause the reply clock from Saturday 00:00 to Monday 00:00 in the client's time zone, if the coach terms allow weekend breaks.

### Learning over time, without AI
- **Trends first:** each coach compared with their own last 4 weeks and with the average of all coaches: job score, manner score, reply time, flags. Show arrows for better or worse.
- **Learn from hand fixes:** every Confirm match, changed pairing, "Reviewed, fine" and Wrong score report is kept (section 5a). A monthly report lists which rule disagreed with a hand fix most often, so the numbers in SETTINGS can be tuned by a person.
- **Automatic tuning later:** only once there are a few hundred graded and hand-checked chats. With fewer, the numbers mislead. Until then a person changes the settings.

## 7. Limits (say these plainly on the page)

- Rules read signals, not meaning. A short correct answer can score Weak, and a long wrong one can score Good. Use it to find chats worth reading, not as a verdict on its own.
- Pairing without the reply button is a best guess. Encouraging coaches to use the reply button on every question makes pairing exact. A reply button on every client message (not only check-ins) would be the single biggest improvement.
- English only. Other languages are shown as Not graded, not scored. Word lists are in `answerCheck.mjs`, and admins can add their own (step 2).
- Moving a question to a call can't be checked: an admin should look at coaches with many Moved to a call tags.
- Wellbeing and under-18 checks are word lists. They catch the clear cases and are a prompt for an admin, not a safeguarding process. A client in crisis needs a person, not a score.
- Sarcasm and real voice note or photo messages are still hard. A polite wrong-topic reply now scores Poor (about 15), and a fast reply that answers nothing no longer scores Weak.
- Covered still leans on shared words. A correct answer in completely different words can score low. The Wrong score button (section 5a) is how those get found and fixed.
- Check me only catches the places the rules know they guessed. A confident wrong score isn't marked, which is why every row has Wrong score.

## 8. Done when

- The out-of-order example pairs A1 with B2, A2 with B1, A3 with B3.
- All 54 checks in `answerCheck.test.mjs` pass against the real version, turned into the project's own test suite.
- The page lists questions newest first, switches to worst first and best first, and filters by coach.
- The test dashboard opens on its own, all 151 test chats pass, it shows the out-of-order example paired correctly, and gives the same scores as the in-app page for the same chat.
- Opening a row writes an audit log line.
- Check me tags show with their reasons, and Check me first works.
- Wrong score and Score is right save reports only admins can see; the download has no real names, ids, emails, phone numbers or links, and each report gives the same score when run again.
- A hand fix survives the next run.
- It is off behind a feature switch until the privacy wording in section 3 is live.
- Opted-out chats never appear in results.
