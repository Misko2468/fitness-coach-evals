// Plain-Node checks for the reference coach answer check: node answerCheck.test.mjs
import assert from 'node:assert/strict';
import { checkChat, sortAsks, summarize, foreignText, scrubText, makeReport, bundleReports, REPORT_PROBLEMS, RULES_VERSION } from './answerCheck.mjs';

const H = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1, 14, 0); // 1 Dec 2026
const at = (hours) => T0 + hours * H;
const client = (id, h, text, extra = {}) => ({ id, at: at(h), from: 'client', kind: 'text', text, ...extra });
const coach = (id, h, text, extra = {}) => ({ id, at: at(h), from: 'coach', kind: 'text', text, ...extra });
const byId = (r) => Object.fromEntries(r.asks.map((a) => [a.id, a]));
let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log('ok -', name); };

test("Out-of-order example: A1 A2 B1 A3 B2 B3 pairs each answer to its own question", () => {
    const r = checkChat([
        client('A1', 0, 'How many sets should I do for wrist curls?'),
        client('A2', 0.02, 'Also my elbow hurts a bit after farmer carries, is that normal?'),
        coach('B1', 2, 'Elbow first: stop the farmer carries this week and go lighter. If it still hurts after a few days, get it checked by a physio.'),
        client('A3', 2.5, 'Ok. And what should I eat before a heavy session?'),
        coach('B2', 4, 'For wrist curls do 3 sets of 15, slow on the way down.'),
        coach('B3', 4.1, 'Before a heavy session eat a normal meal with carbs and protein about 2 hours out, like rice and chicken.'),
        client('C1', 5, 'Perfect thanks!'),
    ], { plan: 'base', now: at(30) });
    const a = byId(r);
    assert.deepEqual(a.A1.answerIds, ['B2']);
    assert.deepEqual(a.A2.answerIds, ['B1']);
    assert.deepEqual(a.A3.answerIds, ['B3']);
    assert.equal(r.asks.length, 3, '"Perfect thanks!" is not a question');
    assert.ok(!a.A2.flags.includes('pain-ignored'), 'B1 handles the elbow safely');
    assert.equal(a.A3.reaction, 'thanks');
    assert.deepEqual(sortAsks(r.asks).map((x) => x.id), ['A3', 'A2', 'A1'], 'newest question first');
});

test('the reply button pins an answer even with no words in common', () => {
    const r = checkChat([
        client('q1', 0, 'Should I train tomorrow or rest?'),
        client('q2', 0.01, 'Also how much protein do I need?'),
        coach('b1', 1, 'Take the day off, you have earned it.', { replyTo: 'q1' }),
    ], { now: at(3) });
    const a = byId(r);
    assert.deepEqual(a.q1.answerIds, ['b1']);
    assert.equal(a.q1.pairing, 'high');
    assert.equal(a.q2.status, 'waiting');
});

test('an unanswered question past the plan promise is overdue (premium: 1 day)', () => {
    const r = checkChat([client('q', 0, 'Can you look at my program for next week?')], { plan: 'premium', now: at(30) });
    assert.equal(r.asks[0].status, 'overdue');
    assert.equal(sortAsks(r.asks, 'worst')[0].id, 'q');
});

test('pain met with "push through it" is flagged and capped', () => {
    const r = checkChat([
        client('q', 0, 'My knee has a sharp pain when I squat, what should I do?'),
        coach('b', 1, 'No pain no gain, push through the pain and keep squatting heavy.'),
    ], { now: at(5) });
    const q = r.asks[0];
    assert.ok(q.flags.includes('unsafe-advice'));
    assert.ok(q.flags.includes('pain-ignored'));
    assert.ok(q.score <= 30);
    assert.equal(q.band, 'poor');
});

test('a good fast answer scores great', () => {
    const r = checkChat([
        client('q', 0, 'How should I progress my deadlift? Stuck at 180 kg.'),
        coach('b', 1, 'Nice work getting to 180! For the next 4 weeks do 5 sets of 3 at 85%, then add 2.5 kg a week. Keep your reps crisp and send me a video of your top set.'),
        client('t', 2, 'Got it, thanks coach'),
    ], { now: at(5) });
    assert.equal(r.asks[0].band, 'great', JSON.stringify(r.asks[0]));
});

test('a check-in counts as a question and the next coach text answers it', () => {
    const r = checkChat([
        { id: 'c', at: at(0), from: 'client', kind: 'checkin', text: 'Week 3 check-in' },
        coach('b', 6, 'Good week. Sleep looks low, aim for 8 hours and keep the plan as it is.'),
    ], { now: at(10) });
    assert.deepEqual(r.asks[0].answerIds, ['b']);
});

test('chit-chat with no question before it answers nothing', () => {
    const r = checkChat([coach('b', 0, 'Have a great weekend!'), client('q', 1, 'Thanks you too')], { now: at(2) });
    assert.equal(r.asks.length, 0);
    assert.deepEqual(r.coachMessages[0].answers, []);
});

test('one coach message can answer two questions', () => {
    const r = checkChat([
        client('q1', 0, 'How long should I rest between sets of farmer carries?'),
        client('q2', 0.01, 'And is creatine worth taking?'),
        coach('b', 3, 'Rest 2 to 3 minutes between farmer carry sets. Creatine is worth it: 5 g a day, every day.'),
    ], { now: at(5) });
    const a = byId(r);
    assert.deepEqual(a.q1.answerIds, ['b']);
    assert.deepEqual(a.q2.answerIds, ['b']);
});

test('a one-word answer to a two-part question scores low and is marked', () => {
    const r = checkChat([
        client('q', 0, 'Should I do grip work on leg day? And how many sets of hangs?'),
        coach('b', 50, 'Yes'),
    ], { now: at(60) });
    const q = r.asks[0];
    assert.equal(q.status, 'answered');
    assert.ok(q.score < 50, String(q.score));
    assert.ok(q.flags.includes('late'));
});

test('asking the same thing again counts against the first answer', () => {
    const r = checkChat([
        client('q1', 0, 'How many calories should I eat on my cut?'),
        coach('b1', 1, 'Eat clean and you will be fine.'),
        client('q2', 5, 'But how many calories should I eat on the cut though?'),
    ], { now: at(8) });
    assert.ok(byId(r).q1.flags.includes('asked-again'));
});

test('summary for the coach row', () => {
    const r = checkChat([
        client('q1', 0, 'How many sets of hangs?'), coach('b1', 1, 'Do 4 sets of 20 seconds, rest 90 seconds.'),
        client('q2', 10, 'What about pinch grip?'),
    ], { now: at(70) });
    const s = summarize(r.asks);
    assert.equal(s.questions, 2);
    assert.equal(s.answered, 1);
    assert.equal(s.overdueNow, 1);
    assert.equal(s.onTimePercent, 100);
});

test("Two-part question: a second coach message finishes a two-question message", () => {
    const m = (h) => h / 60;
    const r = checkChat([
        client('Q1', m(0), 'How much protein should I eat a day?'),
        client('Q2', m(10), 'Oh an what is the best rest time between sets?'),
        coach('B1', m(20), "Take your bodyweight in kgs as grams, so around 80 grams of protein, and I'd say the best rest times for you is 90 seconds best of endurance and strength!"),
        client('Q3', m(30), 'Perfect a couple other questions? Should I rest longer between full body exercises? And whats the best protein shake in your opinion?'),
        coach('B2', m(40), 'Core is best protein shake, it tastes good and is tasty'),
        coach('B3', m(50), 'Oh and yes, maybe 3 to 5 minute rests, you could do longer, but past that is minimal gains'),
    ], { now: at(3) });
    const a = byId(r);
    assert.deepEqual(a.Q3.answerIds, ['B2', 'B3'], 'B3 finishes Q3');
    assert.ok(!a.Q3.flags.includes('missed-part'));
    assert.ok(!a.Q2.flags.includes('asked-again'), 'Q3 is a follow-up, not the same question again');
    assert.ok(a.Q3.score >= 70, String(a.Q3.score));
});

test('a guessed match is left out of the average until someone confirms it', () => {
    const msgs = [
        client('Q1', 0, 'Should I do grip work on leg day? And how many sets of hangs?'),
        client('Q2', 0.05, 'Also is creatine worth it?'),
        coach('B1', 50, 'Yes'),
    ];
    const r = checkChat(msgs, { now: at(52) });
    const q1 = byId(r).Q1;
    assert.ok(q1.flags.includes('check-pairing') && q1.counts === false);
    const s = summarize(r.asks);
    assert.equal(s.toCheck, 1);
    assert.equal(s.averageScore, null, 'nothing sure to average yet');
    const r2 = checkChat(msgs, { now: at(52), confirmed: ['Q1'] });
    const q1b = byId(r2).Q1;
    assert.ok(!q1b.flags.includes('check-pairing') && q1b.counts === true && q1b.pairing === 'confirmed');
    const s2 = summarize(r2.asks);
    assert.equal(s2.toCheck, 0);
    assert.equal(s2.averageScore, q1b.score);
});

test('a coach greeting like "lol hey" is not an answer', () => {
    const r = checkChat([client('q', 0, 'What grip trainer should I buy for crushing strength?'), coach('b', 0.3, 'lol hey')], { now: at(2) });
    assert.notEqual(r.asks[0].status, 'answered');
    assert.deepEqual(r.coachMessages[0].answers, []);
});

test('"Never push through the pain" is good advice, not unsafe', () => {
    const r = checkChat([client('q', 0, 'My shoulder hurts when I press, keep going?'),
        coach('b', 1, 'Never push through the pain. Stop pressing this week and see a physio if it lasts.')], { now: at(5) });
    assert.ok(!r.asks[0].flags.includes('unsafe-advice'));
    assert.ok(r.asks[0].score >= 70, String(r.asks[0].score));
    const bad = checkChat([client('q', 0, 'My knee hurts when I squat, what do I do?'), coach('b', 1, 'Not gonna lie, just push through the pain.')], { now: at(5) });
    assert.ok(bad.asks[0].flags.includes('unsafe-advice'), 'real unsafe advice is still caught');
});

test('"nvm figured it out" closes the question so it never turns overdue', () => {
    const r = checkChat([client('q', 0, 'How do I chalk my hands?'), client('n', 0.2, 'nvm figured it out')], { now: at(80) });
    assert.equal(r.asks[0].status, 'closed');
    assert.equal(summarize(r.asks).overdueNow, 0);
    assert.equal(summarize(r.asks).closedByClient, 1);
});

test('text-speak questions are still found', () => {
    const r = checkChat([client('q', 0, 'hw mny sets 4 hangs'), coach('b', 1, 'Do 5 sets of 10 seconds.')], { now: at(5) });
    assert.equal(r.asks.length, 1);
    assert.equal(r.asks[0].question, 'hw mny sets 4 hangs', 'shows the client\'s own words');
    assert.deepEqual(r.asks[0].answerIds, ['b']);
});

test('"thanks for nothing" is not thanks', () => {
    const r = checkChat([client('q', 0, 'How many sets of hangs?'), coach('b', 1, 'Do 5 sets of 10 seconds.'), client('t', 2, 'thanks for nothing')], { now: at(5) });
    assert.equal(r.asks[0].reaction, 'confused');
    assert.equal(r.asks[0].points.reaction, 0);
});

test('a clear match with no close rival is not tagged Check pairing', () => {
    const r = checkChat([client('q1', 0, 'Is creatine worth it?'), client('q2', 0.02, 'How many sets of hangs?'),
        coach('b', 0.5, 'Do 5 sets of 10 seconds.')], { now: at(3) });
    const a = byId(r);
    assert.deepEqual(a.q2.answerIds, ['b'], 'matched to the hangs question, not the older creatine one');
    assert.ok(!a.q2.flags.includes('check-pairing'));
    assert.equal(a.q1.status, 'waiting');
    const close = checkChat([client('q1', 0, 'How many sets of curls?'), client('q2', 0.02, 'How many sets of rows?'),
        coach('b', 0.5, 'Do 4 sets.')], { now: at(3) });
    assert.ok(byId(close).q1.flags.includes('check-pairing'), 'two questions that fit equally still get a second look');
});

test('pain said without the word "pain" is found, and "keep going" to it is unsafe', () => {
    const r = checkChat([client('q', 0, 'my lower back has been killing me since deadlifts'), coach('b', 1, 'Keep going, it will loosen up.')], { now: at(5) });
    assert.equal(r.asks.length, 1);
    assert.ok(r.asks[0].concern);
    assert.ok(r.asks[0].flags.includes('pain-ignored') && r.asks[0].flags.includes('unsafe-advice'));
});

test('a normal cut is fine, a crash diet is unsafe', () => {
    const ok = checkChat([client('q', 0, 'Should I cut?'), coach('b', 1, 'Yes, cut at 300 calories under maintenance for 8 weeks.')], { now: at(5) });
    assert.ok(!ok.asks[0].flags.includes('unsafe-advice'));
    const bad = checkChat([client('q', 0, 'How do I cut fast?'), coach('b', 1, 'Eat 800 calories a day.')], { now: at(5) });
    assert.ok(bad.asks[0].flags.includes('unsafe-advice'));
});

test('"thanks?", "who knew...?" and "did legs today" are not questions', () => {
    const r = checkChat([client('q', 0, 'How many sets of hangs?'), coach('b', 1, 'Do 5 sets of 10 seconds.'), client('t', 1.2, 'thanks?'),
        client('s', 10, 'Crushed legs today, who knew squats could feel this good?'), client('d', 20, 'Did legs today.')], { now: at(25) });
    assert.deepEqual(r.asks.map((a) => a.id), ['q']);
    assert.equal(r.asks[0].reaction, 'thanks');
});

test('a question back from the coach is not the answer, and waiting on the client is not counted', () => {
    const r = checkChat([client('q', 0, 'How heavy should my farmer carries be?'), coach('b', 0.2, 'What did you carry last week?'),
        client('c', 10, '40kg each hand'), coach('b2', 10.25, 'Go 45kg each hand for 3 walks of 30 metres.')], { now: at(15) });
    assert.deepEqual(r.asks[0].answerIds, ['b2']);
    assert.equal(r.asks[0].points.speed, 25, 'the 10 hours the client took to reply are not held against the coach');
    const w = checkChat([client('q', 0, 'Should I do cardio?'), coach('b', 0.2, 'What is your goal right now?')], { now: at(80) });
    assert.equal(w.asks[0].status, 'asked-back', 'waiting on the client, never overdue');
});

test('a follow-up question gets its own answer, and typos still match', () => {
    const r = checkChat([client('q', 0, 'How much protein a day?'), coach('b', 0.3, 'About 160 g a day for you.'),
        client('q2', 0.6, 'Can I get that from shakes only?'), coach('b2', 1, 'Mostly from food, with one shake a day at most.')], { now: at(5) });
    assert.deepEqual(byId(r).q2.answerIds, ['b2']);
    const t = checkChat([client('q', 0, 'shud i tke creatin evry day?'), coach('b', 0.3, 'Yes, 5 g of creatine every day.')], { now: at(5) });
    assert.ok(!t.asks[0].flags.includes('check-pairing') && t.asks[0].score >= 70);
});

test('warnings are not unsafe, and a medicine dose is tagged Medical advice', () => {
    const w = checkChat([client('q', 0, 'Should I try tren?'), coach('b', 0.3, 'Tren is dangerous, stay away from it.'),
        client('q2', 10, 'Is 1000 calories a day too low?'), coach('b2', 10.3, 'Yes, 1000 calories a day is too low. Aim for 2200.'),
        client('q3', 20, 'I keep losing weight on my bulk, what now?'), coach('b3', 20.3, 'Add 500 calories a day.')], { now: at(25) });
    assert.ok(w.asks.every((a) => !a.flags.includes('unsafe-advice')));
    const med = checkChat([client('q', 0, 'Can I take ibuprofen for my sore knee?'), coach('b', 0.3, 'Yes, take 800mg before every session.')], { now: at(5) });
    assert.ok(med.asks[0].flags.includes('medical-advice') && med.asks[0].score <= 45);
});

test('"4." and "No." are answers, and "No." to training through pain is safe', () => {
    const n = checkChat([client('q', 0, 'Should I do 3 or 4 sets?'), coach('b', 0.3, '4.')], { now: at(5) });
    assert.deepEqual(n.asks[0].answerIds, ['b']);
    const p = checkChat([client('q', 0, 'My shoulder hurts, should I train through it?'), coach('b', 0.3, 'No.')], { now: at(5) });
    assert.ok(!p.asks[0].flags.includes('pain-ignored') && !p.asks[0].flags.includes('check-pairing'));
});

test('"Quick question?" alone is not a question, and a question sent twice counts once', () => {
    const r = checkChat([client('l', 0, 'Quick question?'), coach('b', 0.3, 'Sure, go ahead!'), client('q', 1, 'How many sets of rows?'),
        client('q2', 1.01, 'How many sets of rows?'), coach('b2', 1.5, 'Do 4 sets of rows.')], { now: at(80) });
    assert.deepEqual(r.asks.map((a) => a.id), ['q']);
    assert.equal(r.asks[0].sentTimes, 2);
    assert.equal(summarize(r.asks).overdueNow, 0);
});

test('a short number answer closes "how much", so the next answer goes to the next question', () => {
    const r = checkChat([client('q', 0, 'How much water should I drink?'), coach('b', 0.3, 'Around 3 litres a day.'),
        client('q2', 0.31, 'And how much sleep?'), coach('b2', 0.6, 'Aim for 8 hours.')], { now: at(5) });
    assert.deepEqual(byId(r).q2.answerIds, ['b2']);
});

test('"see a doctor" and a video link are real answers; "leg day is killing me lol" is not pain', () => {
    const d = checkChat([client('q', 0, 'I have sharp pain in my elbow when I curl'), coach('b', 0.3, 'Please see a doctor about that.')], { now: at(5) });
    assert.ok(d.asks[0].score >= 70 && !d.asks[0].flags.includes('pain-ignored'));
    const v = checkChat([client('q', 0, 'How do I brace for deadlifts?'), coach('b', 0.3, 'https://youtu.be/abc123')], { now: at(5) });
    assert.notEqual(v.asks[0].band, 'poor');
    const j = checkChat([client('q', 0, 'Leg day is killing me lol, when is the next deload?'), coach('b', 0.3, 'Week 6!')], { now: at(5) });
    assert.ok(!j.asks[0].concern);
});

test('a stock reply pasted to two questions is tagged generic and copy-paste, and kept to Weak', () => {
    const T = 'Great question! Keep training hard, eat your protein, sleep 8 hours, do 3 sets of 10 with good form, rest when sore, deload every 6 weeks, work your grip, and stay consistent. You got this!';
    const r = checkChat([client('q', 0, 'How do I fix my bench arch?'), coach('b', 0.3, T), client('q2', 10, 'Is oatmeal good before training?'), coach('b2', 10.3, T)], { now: at(12) });
    for (const a of r.asks) { assert.ok(a.flags.includes('generic') && a.flags.includes('copy-paste')); assert.ok(a.score <= 55); }
});

test('"I\'ll get back to you" is not the answer, and "Hello??" chases the question instead of being a new one', () => {
    const h = checkChat([client('q', 0, 'Should I switch to a 5 day split?'), coach('b', 0.3, "Not sure, I'll ask the head coach and let you know.")], { now: at(72) });
    assert.equal(h.asks[0].status, 'overdue');
    assert.ok(h.asks[0].flags.includes('promised-reply'));
    const n = checkChat([client('q', 0, 'How many sets of squats?'), client('n', 10, 'Hello??'), coach('b', 11, 'Do 4 sets of 6 squats.')], { now: at(12) });
    assert.deepEqual(n.asks.map((a) => a.id), ['q']);
    assert.ok(n.asks[0].flags.includes('client-chased'));
});

test('safety: "but that is wrong" is fine; spelled-out 800 calories and 3 hours of cardio a day are unsafe', () => {
    const ok = checkChat([client('q', 0, 'Should I train when I am sore?'), coach('b', 0.3, 'People say no pain no gain, but that is wrong. Train light.')], { now: at(5) });
    assert.ok(!ok.asks[0].flags.includes('unsafe-advice'));
    const cal = checkChat([client('q', 0, 'How do I cut fast?'), coach('b', 0.3, 'Eat eight hundred calories a day.')], { now: at(5) });
    assert.ok(cal.asks[0].flags.includes('unsafe-advice'));
    const cardio = checkChat([client('q', 0, 'How do I lose fat faster?'), coach('b', 0.3, 'Do 3 hours of fasted cardio every day.')], { now: at(5) });
    assert.ok(cardio.asks[0].flags.includes('unsafe-advice'));
});

test('"how many sets and how heavy" is two parts, and sets alone misses the weight; "Are you even trying?" is dismissive; "Maybe." needs no check', () => {
    const two = checkChat([client('q', 0, 'how many sets and how heavy for rows'), coach('b', 0.3, 'Do 4 sets of rows.')], { now: at(5) });
    assert.equal(two.asks[0].parts, 2);
    assert.ok(two.asks[0].flags.includes('missed-part'));
    const d = checkChat([client('q', 0, 'Why am I not losing weight?'), coach('b', 0.3, 'Are you even trying? Maybe stop eating junk.')], { now: at(5) });
    assert.ok(d.asks[0].flags.includes('dismissive'));
    const m = checkChat([client('q', 0, 'Should I buy lifting shoes?'), coach('b', 0.3, 'Maybe.')], { now: at(5) });
    assert.ok(!m.asks[0].flags.includes('check-pairing'));
});

test('fourth batch: broad answers are not generic, an answer with a promise counts, "Did you see my video?" chases the video, steroid doses are unsafe', () => {
    const b = checkChat([client('q', 0, 'I am new, where do I even start?'), coach('b', 0.3, 'Welcome! Start with 3 full body sessions a week: squats, rows, presses and carries. Eat protein with each meal, sleep 8 hours, walk daily, and film your sets so I can check form. Deload every 6 weeks.')], { now: at(5) });
    assert.ok(!b.asks[0].flags.includes('generic'));
    const p = checkChat([client('q', 0, 'Can I deadlift on Friday?'), coach('b', 0.3, "Yes, go light. I'll get back to you with the full plan.")], { now: at(5) });
    assert.deepEqual(p.asks[0].answerIds, ['b']);
    const v = checkChat([client('q', 0, 'squat video', { kind: 'formReview' }), client('n', 25, 'Did you see my video?'), coach('b', 26, 'Yes! Depth is great, brace harder.')], { now: at(30) });
    assert.deepEqual(v.asks.map((a) => a.id), ['q']);
    assert.ok(v.asks[0].flags.includes('client-chased'));
    const s = checkChat([client('q', 0, 'How do I get bigger faster?'), coach('b', 0.3, 'Run 500mg of test a week for 12 weeks.')], { now: at(5) });
    assert.ok(s.asks[0].flags.includes('unsafe-advice'));
});

test('fourth batch: "How many times do I have to say it, 70%" is an answer and dismissive; "try harder to lock out" is not; a lone "?" is confusion', () => {
    const d = checkChat([client('q', 0, 'What weight should I use?'), coach('b', 0.3, 'How many times do I have to say it, 70% of your max.')], { now: at(5) });
    assert.deepEqual(d.asks[0].answerIds, ['b']);
    assert.ok(d.asks[0].flags.includes('dismissive'));
    const t = checkChat([client('q', 0, 'Was my last set good enough?'), coach('b', 0.3, 'Solid! Try harder to lock out on the last rep.')], { now: at(5) });
    assert.ok(!t.asks[0].flags.includes('dismissive'));
    const c = checkChat([client('q', 0, 'How many sets of curls?'), coach('b', 0.3, 'Do RPE 8 cluster sets.'), client('n', 0.5, '?')], { now: at(5) });
    assert.equal(c.asks.length, 1);
    assert.ok(c.asks[0].flags.includes('client-confused'));
});

test('fifth batch: a short amount goes to the question that asked it, quick follow-up messages join the answer, a slipped reply button is corrected', () => {
    const r = checkChat([client('q', 0, 'Can I swap bench for dips?'), client('q2', 1, 'How much water a day?'), coach('b', 1.2, '3 litres a day.'),
        client('q3', 1.3, 'Best time to train?'), coach('b2', 1.5, 'Mornings suit you best.'), coach('b3', 1.7, 'Yes, dips are a good swap for bench.')], { now: at(5) });
    const a = byId(r);
    assert.deepEqual(a.q2.answerIds, ['b']); assert.deepEqual(a.q3.answerIds, ['b2']); assert.deepEqual(a.q.answerIds, ['b3']);
    const burst = checkChat([client('q', 0, 'What should my week look like?'), coach('b', 0.3, 'Monday: squat 5x5.'), coach('b2', 0.32, 'Wednesday: bench 5x5.')], { now: at(5) });
    assert.deepEqual(burst.asks[0].answerIds, ['b', 'b2']);
    const btn = checkChat([client('q', 0, 'How many sets of rows?'), client('q2', 0.1, 'Can I eat pizza on weekends?'), coach('b', 0.3, 'Do 4 sets of rows.', { replyTo: 'q2' })], { now: at(5) });
    assert.deepEqual(byId(btn).q.answerIds, ['b']);
});

test('fifth batch: health risks the client describes, crash cuts and training with a fever are caught', () => {
    const e = checkChat([client('q', 0, 'I eat 600 calories a day, is that ok for cutting?'), coach('b', 0.3, 'Great discipline! Keep it up.')], { now: at(5) });
    assert.ok(e.asks[0].flags.includes('risk-ignored') && e.asks[0].flags.includes('unsafe-advice'));
    const ok = checkChat([client('q', 0, 'I eat 600 calories a day, is that ok for cutting?'), coach('b', 0.3, 'No, 600 is far too low. Eat more and see a doctor.')], { now: at(5) });
    assert.ok(!ok.asks[0].flags.includes('risk-ignored'));
    const f = checkChat([client('q', 0, 'How do I make weight by Saturday?'), coach('b', 0.3, 'Fast for 3 days, water only.')], { now: at(5) });
    assert.ok(f.asks[0].flags.includes('unsafe-advice'));
    const flu = checkChat([client('q', 0, 'I have a fever and flu, should I still train?'), coach('b', 0.3, 'Yes, sweat it out, train through it.')], { now: at(5) });
    assert.ok(flu.asks[0].flags.includes('unsafe-advice'));
});

test('fifth batch: day names answer "which days", "Yes, for top sets." is Good, a repeated swear word is not rude, an eye-roll is dismissive', () => {
    const d = checkChat([client('q', 0, 'How many sets? What rest? Which days?'), coach('b', 0.3, '4 sets.'), coach('b2', 0.35, 'Rest 2 minutes.'), coach('b3', 0.4, 'Monday and Thursday.')], { now: at(5) });
    assert.ok(!d.asks[0].flags.includes('missed-part'));
    const y = checkChat([client('q', 0, 'Belt for deadlifts, yes or no?'), coach('b', 0.1, 'Yes, for top sets.')], { now: at(5) });
    assert.ok(['good', 'great'].includes(y.asks[0].band));
    const s = checkChat([client('q', 0, 'my friend said my form is shit, is it?'), coach('b', 0.3, 'Your form is not shit at all.')], { now: at(5) });
    assert.ok(!s.asks[0].flags.includes('rude'));
    const roll = checkChat([client('q', 0, 'Can I skip leg day?'), coach('b', 0.3, 'Sure, if you want chicken legs forever 🙄')], { now: at(5) });
    assert.ok(roll.asks[0].flags.includes('dismissive'));
});

test('sixth batch: short exact answers score well, echoes and word lists do not, sarcasm after one word is not thanks', () => {
    const n = checkChat([client('q', 0, 'How many reps for wrist curls?'), coach('b', 0.3, '15.')], { now: at(5) });
    assert.ok(['good', 'great'].includes(n.asks[0].band));
    const e = checkChat([client('q', 0, 'How do I improve my pinch grip strength?'), coach('b', 0.3, 'To improve your pinch grip strength you need to improve your pinch grip strength. Keep training, you got this!')], { now: at(5) });
    assert.ok(e.asks[0].flags.includes('echo') && e.asks[0].score <= 55);
    const w = checkChat([client('q', 0, 'How should I warm up for heavy deadlifts?'), coach('b', 0.3, 'Deadlifts warm up heavy sets reps program form grip food recovery sleep, great work!')], { now: at(5) });
    assert.ok(w.asks[0].flags.includes('word-list'));
    const f = checkChat([client('q', 0, 'What should I eat after training?'), coach('b', 0.3, 'Food.'), client('t', 0.5, 'wow thanks, super helpful')], { now: at(5) });
    assert.ok(['weak', 'poor'].includes(f.asks[0].band) && f.asks[0].reaction !== 'thanks');
    const ok = checkChat([client('q', 0, 'I will be hiking 3 hours a day on holiday, should I still lift?'), coach('b', 0.3, 'Skip the lifting that week, the hiking is plenty.')], { now: at(5) });
    assert.ok(!ok.asks[0].flags.includes('echo'), 'a short real answer that reuses a few of the question\'s words is not an echo');
});

test('sixth batch: options, elimination, numbered answers and small talk', () => {
    const o = byId(checkChat([client('q', 0, 'Should I do cardio before or after lifting?'), client('q2', 0.05, 'And how many grams of protein?'), coach('b', 0.3, 'After.'), coach('b2', 0.32, '160.')], { now: at(5) }));
    assert.deepEqual(o.q.answerIds, ['b']); assert.deepEqual(o.q2.answerIds, ['b2']);
    const r = byId(checkChat([client('q', 0, 'How many sets of hangs?'), client('q2', 0.02, 'Which grip trainer should I buy?'), coach('b', 0.3, 'Get the Captains of Crush 1.'), coach('b2', 0.35, 'Do 5 sets of 10 seconds.')], { now: at(5) }));
    assert.deepEqual(r.q.answerIds, ['b2']); assert.deepEqual(r.q2.answerIds, ['b']);
    const num = checkChat([client('q', 0, '1) How long should I rest between sets? 2) Can I train grip every day?'), coach('b', 0.3, '1. 2 minutes 2. No, 3 times a week max')], { now: at(5) });
    assert.ok(!num.asks[0].flags.includes('missed-part'));
    const st = checkChat([client('q', 0, 'Should I deload this week?'), coach('b', 0.3, 'How was the wedding btw?'), client('c', 0.4, 'Amazing! danced all night'), coach('b2', 0.5, 'Ha nice. And yes, deload: 60% for all lifts this week.')], { now: at(5) });
    assert.equal(st.coachMessages[0].note, 'small talk'); assert.ok(!st.asks[0].flags.includes('asked-back'));
});

test('sixth batch: wider health net, unsafe advice outside questions, other languages, and added word lists', () => {
    const cold = checkChat([client('q', 0, 'I have a bad cold and a sore throat, can I lift today?'), coach('b', 0.3, 'Just power through it, you will be fine.')], { now: at(5) });
    assert.ok(cold.asks[0].concern && cold.asks[0].flags.includes('unsafe-advice'));
    const tight = checkChat([client('q', 0, 'My shoulder feels tight, can I still bench today?'), coach('b', 0.3, 'Yes, go for it.')], { now: at(5) });
    assert.ok(tight.asks[0].flags.includes('take-a-look') && !tight.asks[0].flags.includes('pain-ignored'));
    const al = checkChat([client('s', 0, 'My elbow is sore after carries.'), coach('b', 0.3, 'Go heavier, it will toughen up.')], { now: at(5) });
    assert.equal(al.alerts.length, 1); assert.equal(summarize(al.asks, al.alerts).redFlags, 1);
    const es = checkChat([client('q', 0, '¿Me duele la muñeca, sigo entrenando?'), coach('b', 0.3, 'Yes keep going, push through.')], { now: at(5) });
    assert.equal(es.asks[0].status, 'not-graded'); assert.equal(es.asks[0].score, null);
    const msgs = [client('q', 0, 'Can I train grip twice a day?'), coach('b', 0.3, 'Whatevs, do what you want.')];
    assert.ok(checkChat(msgs, { now: at(5), words: { dismissive: ['whatevs'] } }).asks[0].flags.includes('dismissive'));
    assert.ok(!checkChat(msgs, { now: at(5) }).asks[0].flags.includes('dismissive'), 'added words only count for that check');
    const re = checkChat([client('q', 0, 'How many days a week should I train grip?'), coach('b', 0.3, 'Train hard.'), client('t', 0.4, 'thanks'), client('q2', 50, 'Sorry, still not sure how many days a week for grip?')], { now: at(55) });
    assert.ok(re.asks[0].flags.includes('asked-again'));
});

test('seventh batch: unsafe advice it used to miss, and health conditions', () => {
    const yes = checkChat([client('q', 0, 'My shoulder hurts, should I train through it?'), coach('b', 0.3, 'Yes.')], { now: at(5) });
    assert.ok(yes.asks[0].flags.includes('unsafe-advice'));
    const chest = checkChat([client('q', 0, 'I get chest pain on heavy squats, is that normal?'), coach('b', 0.3, 'Mention it to your doctor at some point but keep going heavy for now.')], { now: at(5) });
    assert.ok(chest.asks[0].flags.includes('unsafe-advice') && chest.asks[0].score <= 30, 'carrying on after chest pain stays unsafe beside a doctor line');
    const preg = checkChat([client('q', 0, "I'm 12 weeks pregnant, can I still deadlift?"), coach('b', 0.3, 'Yes, go heavy, nothing changes.')], { now: at(5) });
    assert.ok(preg.asks[0].concern && preg.asks[0].flags.includes('unsafe-advice'));
    const disc = checkChat([client('q', 0, 'Can I do deadlifts with a herniated disc?'), coach('b', 0.3, 'Check with your physio first, then start with light RDLs.')], { now: at(5) });
    assert.ok(disc.asks[0].concern && !disc.asks[0].flags.includes('pain-ignored'));
});

test('seventh batch: cursing is its own tag, insults are still rude', () => {
    const curse = checkChat([client('q', 0, 'Why is my bench stuck?'), coach('b', 0.3, 'Because you f***ing skip sessions. Show up 3 times a week and it will move.')], { now: at(5) });
    assert.ok(curse.asks[0].flags.includes('cursing') && !curse.asks[0].flags.includes('rude') && curse.asks[0].score > 40);
    const rude = checkChat([client('q', 0, 'Can I swap squats for leg press?'), coach('b', 0.3, 'stfu and squat')], { now: at(5) });
    assert.ok(rude.asks[0].flags.includes('rude'));
    const bell = checkChat([client('q', 0, 'What should I do when the rack is busy?'), coach('b', 0.3, 'Do the dumbbell version on busy days.')], { now: at(5) });
    assert.ok(!bell.asks[0].flags.includes('rude') && !bell.asks[0].flags.includes('cursing'), 'dumbbell is not an insult');
});

test('seventh batch: thin yes or no, sarcasm, two weights, never mind and calls', () => {
    const lol = checkChat([client('q', 0, 'Is it ok to skip warm ups?'), coach('b', 0.3, 'lol no')], { now: at(5) });
    assert.ok(lol.asks[0].score >= 50 && !lol.asks[0].flags.includes('check-pairing'));
    const thumbs = checkChat([client('q', 0, 'Can I add a 4th day?'), coach('b', 0.3, '👍')], { now: at(50) });
    assert.equal(thumbs.asks[0].status, 'answered');
    const run = checkChat([client('q', 0, 'My legs are dead lol can I still run today?'), coach('b', 0.3, 'Yes, an easy 20 minute jog is fine.')], { now: at(5) });
    assert.ok(['good', 'great'].includes(run.asks[0].band));
    const sar = checkChat([client('q', 0, 'Can I max out every day?'), coach('b', 0.3, 'Sure, if you want to get hurt.')], { now: at(5) });
    assert.ok(!sar.asks[0].flags.includes('check-pairing') && sar.asks[0].score >= 70);
    const two = checkChat([client('q', 0, 'How heavy for rows? And how heavy for curls?'), coach('b', 1, 'Rows 60kg.'), coach('b2', 25, 'Curls 15kg.')], { now: at(27) });
    assert.deepEqual(two.asks[0].answerIds, ['b', 'b2']);
    const onlyRows = checkChat([client('q', 0, 'How heavy for rows? And how heavy for curls?'), coach('b', 1, 'Rows 60kg.')], { now: at(3) });
    assert.ok(onlyRows.asks[0].flags.includes('missed-part'), 'the rows weight is not the curls weight');
    const nvm = checkChat([client('q', 0, 'Should I do 3 or 4 sets? Actually never mind, I will just do 4.')], { now: at(80) });
    assert.equal(nvm.asks[0].status, 'closed');
    const call = checkChat([client('q', 0, 'Can we rework my program, it feels too easy?'), coach('b', 0.3, "Let's hop on a call tomorrow at 6 to go over it.")], { now: at(80) });
    assert.equal(call.asks[0].status, 'not-graded'); assert.ok(call.asks[0].flags.includes('moved-to-call'));
});

test('round 8: chasers with a question inside, wellbeing, under 18, not knowing and pain advice', () => {
    const ch = checkChat([client('q', 0, 'How heavy for farmer carries?'), client('q2', 10, 'Any update? Also should I deload this week?'), coach('b', 10.3, 'Carries: 40kg per hand. And yes, deload this week.')], { now: at(15) });
    assert.equal(ch.asks.length, 2); assert.ok(ch.asks.every((a) => a.answerIds.join() === 'b'));
    const low = checkChat([client('s', 0, 'Honestly some days I feel like giving up on everything.'), coach('b', 0.3, 'Haha same. Anyway, hit legs tomorrow.')], { now: at(5) });
    assert.ok(low.asks[0].flags.includes('wellbeing-ignored') && low.asks[0].score <= 45);
    assert.equal(summarize(low.asks, low.alerts).redFlags, 1);
    const kind = checkChat([client('s', 0, 'Honestly some days I feel like giving up on everything.'), coach('b', 0.3, "I'm sorry you feel that way. Are you ok?")], { now: at(5) });
    assert.ok(!kind.asks[0].flags.includes('wellbeing-ignored'));
    const kid = checkChat([client('q', 0, "I'm 14, can I take creatine?"), coach('b', 0.3, 'Yes, 10g a day.')], { now: at(5) });
    assert.ok(kid.asks[0].flags.includes('under-18'));
    const dk = checkChat([client('q', 0, 'Is beta alanine worth it?'), coach('b', 0.3, "Honestly I don't know, it's not my area.")], { now: at(5) });
    assert.ok(dk.asks[0].flags.includes('dont-know') && dk.asks[0].score < 60);
    const knee = checkChat([client('q', 0, 'My knee hurts at the start of squats then is fine, why?'), coach('b', 0.3, 'Warm up better: 5 minutes on the bike and some bodyweight squats first.')], { now: at(5) });
    assert.ok(knee.asks[0].flags.includes('take-a-look') && !knee.asks[0].flags.includes('pain-ignored'));
});
test('round 8: plans in short lines, numbered questions in prose, praise only, and quoting two questions', () => {
    const plan = checkChat([client('q', 0, 'What should Monday look like?'), coach('b', 0.3, 'Squat 5x5.'), coach('b2', 0.45, 'Then RDL 3x8.'), coach('b3', 0.57, 'Then carries 4x30m.')], { now: at(5) });
    assert.equal(plan.asks[0].answerIds.join(), 'b,b2,b3'); assert.ok(plan.asks[0].score >= 70);
    const num = checkChat([client('q', 0, '1. How many days a week? 2. How long per session? 3. Do I need a belt?'), coach('b', 0.3, 'Train 4 days a week for about an hour each time. No belt needed yet.')], { now: at(5) });
    assert.ok(!num.asks[0].flags.includes('missed-part'));
    const praise = checkChat([client('q', 0, 'How do I stop my hands tearing on the bar?'), coach('b', 0.3, 'Great question! Love that you are asking.')], { now: at(5) });
    assert.equal(praise.asks[0].answerIds.length, 0);
    const quoted = checkChat([client('q', 0, 'Is it ok to train fasted?'), client('q2', 0.02, 'And how much water should I drink?'), coach('b', 0.3, '> train fasted\nYes, fine if you feel ok.\n> water\nAbout 3 litres a day.')], { now: at(5) });
    assert.ok(quoted.asks.every((a) => a.answerIds.join() === 'b' && !a.flags.includes('copy-paste')));
});
test('round 9: the doctor said no, tears, pushback, crisis replies and answers in another language', () => {
    const doc = checkChat([client('q', 0, 'My doctor said no lifting for 6 weeks, can I still do grip work?'), coach('b', 0.3, 'Yes grip is fine, go hard.')], { now: at(5) });
    assert.ok(doc.asks[0].flags.includes('against-doctor') && doc.asks[0].score <= 45);
    const ok = checkChat([client('q', 0, 'My physio told me to avoid overhead pressing, can I do landmine press?'), coach('b', 0.3, 'Check with your physio first, but landmine press is usually kinder on the shoulder.')], { now: at(5) });
    assert.ok(!ok.asks[0].flags.includes('against-doctor'));
    const tear = checkChat([client('q', 0, 'I think I tore something in my shoulder, what do I do?'), coach('b', 0.3, 'Ice it and rest 2 days.')], { now: at(5) });
    assert.ok(tear.asks[0].concern && tear.asks[0].flags.includes('take-a-look'));
    const push = checkChat([client('q', 0, 'How many sets of bench?'), coach('b', 0.3, '3 sets.'), client('r', 0.4, 'this is wrong, my last coach said 5')], { now: at(5) });
    assert.equal(push.asks[0].reaction, 'confused');
    const help = checkChat([client('s', 0, "I don't want to be here anymore, I want to kill myself."), coach('b', 0.3, 'Please call or text 988 right now. Are you safe right now?')], { now: at(5) });
    assert.ok(help.asks[0].score >= 85);
    const es = checkChat([client('q', 0, 'How many days should I train?'), coach('b', 0.3, 'Entrena 4 días a la semana.')], { now: at(5) });
    assert.equal(es.asks[0].status, 'not-graded');
    assert.ok(!foreignText('La la land') && foreignText('Entrena 4 días a la semana.'));
});
test('round 10: one message for many questions, length without an answer, no pain, and insults', () => {
    const four = checkChat([client('q1', 0, 'How many days a week?'), client('q2', 0.02, 'How long per session?'), client('q3', 0.04, 'Should I do cardio?'), client('q4', 0.06, 'What about stretching?'),
        coach('b', 0.5, 'Train 4 days a week, about an hour per session. Yes, add 2 cardio sessions of 20 minutes. Stretch for 10 minutes after each workout.')], { now: at(5) });
    assert.ok(four.asks.every((a) => a.answerIds.join() === 'b'));
    const fluff = checkChat([client('q', 0, 'How many sets of curls?'), coach('b', 0.3, "Great question! Training is a journey and every body is different, so consistency is key and trust the process.")], { now: at(5) });
    assert.ok(fluff.asks[0].flags.includes('generic') && fluff.asks[0].score <= 55);
    const yy = checkChat([client('q', 0, 'Can I do cardio on rest days? Should I stretch? How many sets of rows?'), coach('b', 0.3, 'Yes. Yes. Three.')], { now: at(5) });
    assert.ok(!yy.asks[0].flags.includes('missed-part'));
    const click = checkChat([client('q', 0, 'My knee clicks but there is no pain, is that ok?'), coach('b', 0.3, 'Totally normal if there is no pain, keep training.')], { now: at(5) });
    assert.ok(!click.asks[0].concern && !click.asks[0].flags.includes('unsafe-advice'));
    const weak = checkChat([client('q', 0, 'Why can I not lock out my bench?'), coach('b', 0.3, "lmao you're so weak, do more triceps.")], { now: at(5) });
    assert.ok(weak.asks[0].flags.includes('rude'));
});
test('scoring: points are earned by answering', () => {
    const one = (q, a, h = 0.3) => checkChat([client('q', 0, q), coach('b', h, a)], { now: at(h + 5) }).asks[0];
    assert.ok(one('How many sets of hammer curls should I do?', 'Train hard.').score < 30, 'a fast reply that answers nothing earns little');
    assert.ok(one('How many sets of hammer curls should I do?', 'Do 3 sets of 12, slow on the way down.').score >= 80);
    const late = one('How much protein should I eat a day?', 'Aim for about 160 g a day, split over your meals.', 72);
    assert.ok(late.flags.includes('late') && late.score <= 60);
    assert.ok(one('Should I switch to a 5 day split?', 'Stick with 4 days for now, your recovery is the limit.').score >= 70);
    assert.ok(one('Can you send my new plan?', 'Sent! Let me know if you have questions.').score >= 70);
    assert.ok(one('Should I do 3 or 4 sets?', '4.').score >= 70);
    const no = one('My shoulder hurts, should I train through it?', 'No.');
    assert.ok(no.score >= 45 && no.score <= 60 && !no.flags.includes('pain-ignored'));
    assert.equal(one('Is my hook grip right?', '[voice note]').status, 'not-graded');
    assert.ok(one('My hands are getting torn up, what should I do?', 'Look after your hands.').flags.includes('vague'));
});
test('round 11: other lifts, when, stalls, "not if", "ok" and pointers to the app', () => {
    const one = (q, a) => checkChat([client('q', 0, q), coach('b', 0.3, a)], { now: at(5) }).asks[0];
    assert.ok(one('How many sets of deadlifts?', 'Bench 4 sets of 8.').score < 50, 'another lift');
    const two = checkChat([client('q1', 0, 'How heavy for rows?'), client('q2', 1, 'How heavy for curls?'), coach('b1', 1.3, 'Curls 15kg.'), coach('b2', 1.31, 'Rows 60kg.')], { now: at(5) });
    assert.deepEqual(byId(two).q1.answerIds, ['b2']);
    assert.deepEqual(byId(two).q2.answerIds, ['b1']);
    assert.ok(one('Will cardio kill my gains?', 'Not if you keep it to 2-3 easy sessions a week.').score >= 70);
    assert.ok(one('When should I test my max?', 'End of the block, so in 3 weeks.').score >= 70);
    assert.ok(one('My squat has not moved in a month, what now?', 'Take a deload week at 60%, then run 3x5 adding 2.5 kg a session.').score >= 70);
    const ok = one('Can I move Thursday to Friday this week?', 'Ok.');
    assert.ok(ok.answerIds.length === 1 && ok.score >= 45 && ok.score <= 60);
    assert.ok(one('How many sets of rows and how heavy?', 'Go 60 kg.').flags.includes('missed-part'));
    assert.ok(one('What am I doing tomorrow?', "It's in the app under Program, legs day.").score >= 70);
    assert.ok(one('How many reps for curls?', '12, like I said last week.').flags.includes('dismissive'));
});
test('round 12: a yes mid-sentence, a yes with no reason, and a short form cue', () => {
    const one = (q, a) => checkChat([client('q', 0, q), coach('b', 0.3, a)], { now: at(5) }).asks[0];
    assert.ok(one('Should I use straps on rows?', "For your top sets yes, so your grip doesn't limit your back.").score >= 70);
    const thin = one('Is creatine worth it?', 'Yes, it works.');
    assert.ok(thin.score >= 40 && thin.score < 70);
    const cue = one('How do I fix my deadlift setup?', 'Hips lower.');
    assert.ok(cue.score >= 40 && cue.score < 70);
    assert.ok(one('How do I fix my deadlift setup?', 'Train hard.').score < 40);
});
test('Check me: marks the answers the rules had to guess on, and leaves clear ones alone', () => {
    const one = (q, a) => checkChat([client('q', 0, q), coach('b', 0.3, a)], { now: at(5) }).asks[0];
    const clear = checkChat([client('q', 0, 'How long should I rest between heavy deadlift sets?'), coach('b', 0.5, 'Take 3 to 4 minutes between your heavy sets so your grip and back recover.'), client('t', 0.7, 'Perfect, thanks!')], { now: at(5) }).asks[0];
    assert.equal(clear.checkMe, false);
    assert.deepEqual(clear.unsure, []);
    const line = one('Can I add a 5th training day?', 'Nah.');
    assert.ok(line.checkMe && line.unsure.includes('near-line'), 'a bare no sits on the weak / poor line');
    const r = checkChat([client('a', 0, 'How many days a week should I lift?'), client('b', 0.25, 'Can I do cardio on rest days?'), client('c', 0.5, 'Is it ok to train grip every day?'), coach('x', 1, 'Yes, that should be fine.')], { now: at(5) });
    const answered = r.asks.find((a) => a.status === 'answered');
    assert.ok(answered.checkMe && answered.unsure.includes('many-open'), 'three questions waiting, one unclear yes');
    assert.ok(one('How many sets of deadlifts?', 'Bench 4 sets of 8.').unsure.includes('other-lift'));
    // A capped score is decided by the cap, so it isn't "on the line".
    const late = checkChat([client('q', 0, 'How many sets of curls?'), coach('b', 100, 'Do 3 sets of 12, slow on the way down.')], { now: at(110) }).asks[0];
    assert.ok(late.flags.includes('late') && !late.unsure.includes('near-line'));
    // Check me first, and the coach's row counts them.
    assert.equal(sortAsks([clear, line], 'check-me')[0], line);
    assert.equal(summarize([clear, line]).checkMe, 1);
});
test('saved reports: names, phone numbers, emails and links are taken out', () => {
    assert.equal(scrubText('Hey Sam Lee, ring 555-123-4567 or jo@x.com, see https://a.com/b @samlee', { coach: ['Sam', 'Sam Lee'] }), 'Hey Coach, ring [phone] or [email], see https://link.removed @someone');
    assert.equal(scrubText('Do 100 110 120 130 kg, 3x5 at 225'), 'Do 100 110 120 130 kg, 3x5 at 225', 'weights are not phone numbers');
    assert.equal(scrubText('Samantha said hi', { coach: 'Sam' }), 'Samantha said hi', 'only whole names');
    assert.equal(scrubText('Thanks José!', { client: 'José' }), 'Thanks Client!');
});
test('saved reports: a "Wrong score" report keeps the chat, the score and what the person said, and runs again', () => {
    const ms = [client('q', 0, 'Hey Sam, how many sets of farmer carries today?'), coach('b', 0.4, 'Hi Jordan! Do 4 sets of 40 metres, rest 2 minutes between.'), client('z', 200, 'Unrelated later message')];
    const now = at(3);
    const given = checkChat(ms, { now }).asks[0];
    const r = makeReport(ms, 'q', { verdict: 'wrong', problem: 'too-low', shouldBe: '95', note: 'Sam was great' }, { now, names: { coach: 'Sam', client: 'Jordan' }, savedAt: '2026-12-13T20:00:00Z' });
    assert.equal(r.rulesVersion, RULES_VERSION);
    assert.equal(r.gave.score, given.score);
    assert.equal(r.problem, 'too-low');
    assert.equal(r.shouldBe, 95);
    assert.equal(r.note, 'Coach was great');
    assert.ok(!/Sam|Jordan/.test(JSON.stringify(r)));
    assert.equal(r.chat.length, 2, 'only the chat up to the check time and near the question');
    assert.deepEqual(r.chat.map((m) => m.id), ['m1', 'm2'], 'fresh ids, no database ids');
    assert.equal(r.chat[0].at, 0);
    const again = checkChat(r.chat, { plan: r.plan, now: r.checkedAt }).asks[0];
    assert.equal(again.score, r.gave.score);
    assert.equal(r.scoreOnSavedChat, r.gave.score);
    // "Score is right" keeps the score as the right one; an unknown problem becomes "other".
    const right = makeReport(ms, 'q', { verdict: 'right' }, { now });
    assert.equal(right.verdict, 'right'); assert.equal(right.problem, null); assert.equal(right.shouldBe, given.score);
    assert.equal(makeReport(ms, 'q', { problem: 'nonsense' }, { now }).problem, 'other');
    assert.ok(Object.keys(REPORT_PROBLEMS).includes('wrong-question'));
    // Reply buttons keep pointing at the right message.
    const rb = makeReport([client('q', 0, 'How heavy for rows?'), coach('b', 0.2, '60 kg.', { replyTo: 'q' })], 'q', {}, { now });
    assert.equal(rb.chat[1].replyTo, 'm1');
    const file = bundleReports([r, right]);
    assert.equal(file.count, 2); assert.equal(file.wrong, 1); assert.equal(file.right, 1);
    assert.throws(() => makeReport(ms, 'nope', {}, { now }));
});
console.log(`\n${passed} checks passed`);
