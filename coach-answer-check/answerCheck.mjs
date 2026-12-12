// Coach answer check: reference version (no AI, no packages, no network, never reads the clock).
//
// Pairs each client question in a coach-client chat with the coach message(s) that answer it, even when the
// chat is out of order (A1 A2 B1 A3 B2 B3), then grades each answer 0-100 with plain rules.
// See SPEC.md next to this file. This is a worked example of the rules, not wired into the app.
//
//   checkChat(messages, { plan, now }) -> { asks, coachMessages }
//   summarize(asks)                    -> one coach's numbers for the dashboard
//   sortAsks(asks, 'newest' | 'worst' | 'best')
//
// A message: { id, at (ms), from: 'coach' | 'client' | 'system', kind, text, replyTo?, form?, notes? }
// kind (as the paid coaching chat has them): 'text' | 'checkin' | 'formReview' | 'formNotes' | 'group' | 'system'.

export const SETTINGS = Object.freeze({
    genericTopics: 5,       // a reply touching this many topics but not the question's reads as a template
    promiseDays: { group: 2, base: 2, checkin: 2, premium: 1 },
    burstMs: 5 * 60 * 1000,            // client messages this close together, with no coach line between, are one turn
    fastMs: 4 * 60 * 60 * 1000,        // an answer inside 4 hours gets full speed points
    reactionWindowMs: 2 * 24 * 60 * 60 * 1000,
    askedAgainWindowMs: 3 * 24 * 60 * 60 * 1000,
    linkAt: 3,                         // a coach message answers a question at this pairing score or more
    clearLead: 1.5,                    // a low match counts as medium when it shares a topic or words and beats every other question by this much
    highAt: 8,                         // ... and is a sure pairing from here
    mediumAt: 4,                       // a fair pairing from here
    alsoAt: 4.5,                       // a second question is also answered by the same message from here
    points: { speed: 25, coverage: 25, substance: 20, care: 15, reaction: 15 },
    caps: { unsafe: 30, rude: 40, painIgnored: 45, medical: 45, generic: 55 },
    bands: [[85, 'great'], [70, 'good'], [50, 'weak'], [0, 'poor']],
});

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

/* ---------------------------------------------------------------- words */

const STOP = new Set(('a an the and or but if so to of in on at for with from by as is are am was were be been being it its '
    + 'this that these those i me my mine you your yours we our us he she they them their his her im ive id ill youre '
    + 'do does did doing done have has had having can could should would will shall may might must just really very '
    + 'not no yes ok okay hey hi hello thanks thank also too then than there here what when where why how who which '
    + 'about any some more most much many get got go going want wanted need know think thought like make feel today '
    + 'yesterday tomorrow week day still again now one bit lot little maybe sure good great well right yeah yep').split(' '));

// Topic words, matched on the start of a word ('calori' finds calorie and calories). One word can sit in two topics.
export const TOPICS = Object.freeze({
    grip: ['grip', 'forearm', 'wrist', 'finger', 'hand', 'gripper', 'pinch', 'crush', 'hang', 'chalk', 'thumb', 'coc'],
    deadlift: ['deadlift', 'dl', 'rdl', 'hinge'],
    squat: ['squat', 'leg', 'quad', 'knee', 'lunge'],
    press: ['bench', 'press', 'ohp', 'overhead', 'push', 'dip', 'tricep'],
    pull: ['row', 'lat', 'pullup', 'chinup', 'chin', 'curl', 'bicep'],
    shoulder: ['shoulder', 'rotator', 'delt'],
    strongman: ['stone', 'atlas', 'yoke', 'log', 'farmer', 'carry', 'sandbag', 'keg', 'axle'],
    program: ['program', 'plan', 'routine', 'split', 'block', 'schedule', 'session', 'workout', 'phase'],
    volume: ['set', 'rep', 'volume', 'rpe', 'rir', 'failure', 'load', 'weight', 'percent', 'max', 'pr', '1rm', 'heavy', 'light', 'kg', 'lb'],
    recovery: ['rest', 'day off', 'time off', 'off day', 'recover', 'deload', 'sleep', 'sore', 'doms', 'tired', 'fatigue', 'stretch', 'mobility'],
    food: ['eat', 'food', 'diet', 'calori', 'protein', 'carb', 'fat', 'macro', 'meal', 'cut', 'bulk', 'water', 'supplement', 'creatine', 'snack', 'shake'],
    bodyweight: ['bodyweight', 'scale', 'weigh', 'lost', 'gain', 'lose'],
    cardio: ['cardio', 'run', 'walk', 'conditioning', 'bike', 'steps', 'hiit'],
    pain: ['pain', 'hurt', 'injur', 'sharp', 'swell', 'numb', 'tingl', 'strain', 'sprain', 'tendon', 'elbow', 'ache', 'aching', 'tweak', 'lower back', 'back pain', 'spasm', 'dizz'],
    illness: ['sick', 'cold', 'flu', 'fever', 'cough', 'sneez', 'virus', 'covid', 'congest', 'chest', 'illness'],
    form: ['form', 'technique', 'cue', 'video', 'film', 'record', 'clip', 'posture', 'brace', 'depth', 'grip width', 'stance'],
    checkin: ['checkin', 'check', 'progress', 'photo'],
});

// Topics so common in coaching that sharing one says little on its own.
const WEAK_TOPICS = new Set(['volume', 'program', 'checkin']);

const QUESTION_START = /^(how|what|when|where|why|who|which|should|shall|can|could|would|will|is|are|am|do|does|did|was|were|have|has|any|anyone|isnt|arent|dont|doesnt|cant|wont)\b/i;
const ASK_PHRASES = [/\blet me know\b/i, /\b(can|could|would) you\b/i, /\bnot sure\b/i, /\bwondering\b/i, /\bthoughts\b/i,
    /\bany (tips|advice|ideas)\b/i, /\bhelp\b/i, /\badvice\b/i, /\bconfused\b/i, /\bwhat do you think\b/i, /\bshould i\b/i,
    /\bis (it|this|that) (ok|okay|fine|normal|bad)\b/i, /\bidk (if|what|how)\b/i];
const BODY = '(?:back|knee|shoulder|elbow|wrist|hip|neck|ankle|hamstring|forearm|finger|hand|foot|feet|calf|groin|bicep|tricep|pec|chest|leg|arm)s?';
// Pain said without the word pain: "my lower back has been killing me", "my knee is aching", "tweaked my wrist".
const BODY_PAIN = new RegExp('\\b' + BODY + '\\b[^.!?]{0,30}\\b(killing me|kills me|aching|aches|achy|throbbing|locked up|giving out|gave out|messed up|acting up|flared? up|on fire)\\b'
    + '|\\b(killing|wrecked|messed up|tweaked|pulled|hurt|jacked up) (my|a|the) (lower |upper |left |right )?' + BODY + '\\b|\\b(spasms?|throbbing|pulled a muscle)\\b', 'i');
const CONCERN_WORDS = /\b(pain|painful|hurts?|hurting|injur\w*|sharp|swell\w*|swollen|numb\w*|tingl\w*|dizz\w*|faint\w*|passed out|black(ed)? out|chest pain|short of breath|popped|pop in|strain\w*|sprain\w*|torn|tear in|bruis\w*|nause\w*|threw up)\b/i;
// "Leg day is killing me lol" is about a hard session, not an injury.
const TRAINING_DAY = /\b(leg|arm|chest|back|shoulder|push|pull|upper|lower|full body) days?\b/gi;
const JOKE = /\b(lol|lmao|haha\w*|jk|lmfao)\b|😂|🤣|😅/i;
const CONCERN = { test: (s) => CONCERN_WORDS.test(s) || (BODY_PAIN.test(String(s).replace(TRAINING_DAY, '')) && !JOKE.test(s)) };
const SAFETY = /\b(stop|rest it|ease off|back off|take it easy|pain[- ]free|doctor|dr\b|physio\w*|physical therap\w*|pt\b|medical|get it (checked|looked at)|see (a|someone|somebody)|urgent care|er\b|don'?t push|skip|swap|lighter|deload|ice|heat)\b/i;
// Not real questions: "who knew squats could feel this good?"
const RHETORICAL = /\b(who knew|who would'?ve thought|who would have thought|who'?d have thought|guess what|how (cool|awesome|crazy|sick|amazing|good) is that|isn'?t (it|that) (great|awesome|crazy|amazing)|what a (day|session|workout|lift)|ya know|you know what)\b/i;
// "Do", "did", "is"... only start a question when someone follows: "did legs today" is a statement, "do I rest?" a question.
const AUX_START = /^(do|does|did|have|has|is|are|am|was|were)\b/i;
const AUX_QUESTION = /^(do|does|did|have|has|is|are|am|was|were)\s+(i|you|u|we|it|this|that|these|those|he|she|they|there|anyone|someone|people|the|a|an|my|your|me)\b/i;
const ACK_ONLY = /^(ok(ay)?|k|kk|cool|nice|thanks?|thank you|thx|ty|got it|sure|yep|yes|no|lol|haha|great|perfect|sounds good|will do|bet|nice one|[\p{Extended_Pictographic}\s]+)[.!]*$/iu;
// A coach line that is only a nod (a bare "yes" or "no" is still an answer, just a thin one).
// One or more nods in a row ("lol hey", "ok cool!") answer nothing.
const COACH_NOD = /^(?:(?:ok(?:ay)?|k|kk|cool|nice|thanks?|thank you|thx|ty|got it|lol|haha|hey|hi|hello|morning|night|sounds good|will do|bet|on it|one sec|give me (?:a|one) (?:sec|min)|\p{Extended_Pictographic})[\s,.!]*)+$/iu;
const THANKS = /\b(thanks?|thank you|thx|ty|got it|perfect|makes sense|awesome|helpful|will do|sounds good|that helps|appreciate|legend)\b|[👍🙏💪🔥]/iu;
// Sounds like thanks but isn't: "thanks for nothing", "wow so helpful", "that didn't help".
const NOT_HELPED = /\b(thanks? for nothing|thanks? anyway|yeah,? right|(wow|great|real|so|very),? (so )?helpful,? (not|lol|smh)|not (helpful|useful|what i asked)|useless|(didn'?t|doesn'?t|did not|does not) help|that'?s not an answer)\b/i;
const CONFUSED = /^\s*\?+\s*$|\b(confused|don'?t (get|understand)|didn'?t (answer|say)|what do you mean|not what i asked|still (not|don'?t|confused|unsure|waiting)|huh|you (missed|skipped))\b|\?\?/i;
// The client sorted it out themselves: closes their latest open question, so it never turns overdue.
// A promise to answer later ("I'll get back to you", "Not sure, I'll ask the head coach"): not the answer.
const HOLDING = /\b(i'?ll|i will|let me|lemme|gonna|going to|will)\s+(get back to you|circle back|follow up|find out|look into (it|this|that)|check (on|with|and get back)|ask (the |my |our )?(head coach|boss|team|someone|other coaches?|nutritionist|physio)|let you know|think about it|have a think|get you an answer|come back to (you|this|it))|\bget back to you\b|\b(will|i'?ll) (reply|answer|respond) (later|soon|tomorrow|tonight|properly)\b/i;
// Chasing an earlier question ("?", "Hello??", "Any update on my program?"): not a new question.
const NUDGE = /^\s*(\?+|\.\.\.+|(hello|hi|hey|yo|coach|helloo+)\s*\?+|(any|got an?) (update|news|word|answer|reply|response)s?\b[^.!]*|(did|have) you (see|get|read|seen|watch|watched|look at|looked at|had a chance)\b[^.!]*|bump\b.*|(just )?following up\b.*|still waiting\b.*|(still )?waiting on (this|that|an answer|a reply|you)\b.*|ping\b.*)\s*[?!.]*\s*$/i;
const RESOLVED = /\b(nvm|never ?mind|figured it out|worked it out|sorted it( out)?|found it|ignore (that|my last|that question)|scratch that|all good now|no need anymore)\b/i;
const LINK = /https?:\/\/\S+|\bwww\.\S+/i;
// Sending them to someone qualified: the right answer to a pain question, even when short.
const REFERRAL = /\b(doctor|dr\b|physio\w*|physical therap\w*|gp\b|urgent care|er\b|get it (checked|looked at)|see (a|someone|somebody) (about|for|qualified))/i;
// "Should I train through it?" answered "No." is a safety line.
const KEEP_GOING_Q = /\b(should|can|could|do) (i|we)\b[^?.!]*\b(train|keep|push|lift|carry on|continue|go on|work|play)\b|\bis it (ok|okay|fine|safe) to (train|keep|lift|push|continue)\b/i;
const NO_START = /^\s*(no|nope|nah|don'?t|do not|absolutely not|definitely not|hell no|not yet)\b/i;
// A medicine with a dose or a "take it": a coach shouldn't prescribe. "Ask your doctor or pharmacist" is fine.
const MEDS = /\b(ibuprofen|advil|motrin|aleve|naproxen|tylenol|acetaminophen|paracetamol|aspirin|painkillers?|pain killers?|muscle relaxants?|cortisone|prednisone|antibiotics?|codeine|tramadol|oxy\w*|ambien|xanax|adderall|nsaids?)\b/i;
const MED_DOSE = /\b\d+\s?(mg|mcg|ml|pills?|tablets?)\b|\b(take|pop|use|try|have|grab)\b/i;
const MED_OK = /\b(doctor|pharmacist|gp|physician|dr)\b/i;
const DOSE = /\b\d+\s?(mg|mcg|ml|pills?|tablets?)\b/i;
const medicalIn = (text, question = '') => (MEDS.test(question) && (DOSE.test(text) || /^\s*(yes|yeah|sure|yep)\b[^.!?]*\btake\b/i.test(text)) && !MED_OK.test(text)) || pieces(text).some((pc) => { const m = MEDS.exec(pc); return m && MED_DOSE.test(pc) && !MED_OK.test(pc) && !NEGATED.test(pc.slice(0, m.index)); });
const YES_NO = /^\s*(yes|yeah|yep|yup|no|nope|nah|definitely|absolutely|not yet|maybe|probably|possibly|depends|it depends|not really|kinda|sort of|i'?d say (yes|no))\b/i;
const HOW_MUCH = /\bhow (much|many|heavy|long|often|far|big|fast|soon)\b|\bwhat (weight|percent|number|time)\b/i;
// "How heavy" is answered by a weight, "how long" by a time, "how often" by how many times. Any other "how much" by a number.
const MEASURES = [
    [/\bhow heavy\b|\bwhat (weight|load)\b|\bhow much (weight|load)\b/i, /\d\s*(kg|kgs|kilos?|lbs?|pounds?|percent)\b|\d\s*%|\b(of|your) (your )?(max|1rm|e1rm|working weight|top set)\b|\b(rpe|rir)\s*\d|\b\d\s*(rpe|rir)\b|\bbody ?weight\b|\bbw\b|\bempty bar\b|\b(light|lighter|very light|moderate|medium|heavy|heavier|easy|same weight|same as last)\b/i],
    [/\bhow long\b|\bwhat time\b/i, /\d\s*(s|sec|secs|seconds?|mins?|minutes?|h|hrs?|hours?|days?|weeks?|wks?|months?|years?)\b|\b(few|couple( of)?)\s+(seconds|minutes|hours|days|weeks|months)\b|\d\s*(am|pm)\b|\d:\d\d|\b(am|pm|morning|evening|night|noon|midnight|tomorrow|tonight)\b/i],
    [/\bhow often\b|\bhow many times\b/i, /\d\s*(x|times?)\b|\b(once|twice|daily|every|each)\b|\bper (day|week|session)\b|\ba (day|week)\b/i],
];
const measureOf = (part) => { const m = MEASURES.find(([q]) => q.test(clean(part))); return m ? m[1] : null; };
/** Does this answer text answer this question part's "how much"? null when the part asks no "how much". */
const answersAmount = (part, text) => {
    const need = measureOf(part);
    if (need) return need.test(digitize(clean(text)));
    if (HOW_MUCH.test(clean(part))) return /\d/.test(digitize(clean(text))) ? true : null;
    return null;
};
// A broad ask ("where do I start?", "any tips?") is rightly answered with a bit of everything.
const BROAD = /\b(where (do|should|can) i (even )?start|how (do|should) i (get started|start|begin)|any (tips|advice|pointers)|what should i (know|focus on)|i'?m new|i am new|beginner|general advice|overall)\b/i;
const ACTION = /\b(try|do|add|drop|keep|cut|swap|start|stop|rest|aim|use|hold|go|switch|move|take|eat|sleep|film|send|record|push|pull|lower|raise|increase|decrease|hit)\b/i;
const SPECIFIC = /\d|\b(sets?|reps?|kg|lbs?|minutes?|mins?|seconds?|secs?|rpe|rir|grams?|g\b|%|percent|x\d)/i;
const ENCOURAGE = /\b(nice|great job|good job|well done|proud|solid|progress|keep it up|love (that|this|it|seeing)|strong|crushing|smashed|good work|awesome|huge)\b/i;
const DISMISSIVE = /\b(google it|obviously|whatever|idk|figure it out|not my problem|read the (program|plan)|i already told you|stop asking|as i said|are you even (trying|listening|reading)|(it'?s )?not rocket science|stop (complaining|whining|making excuses)|quit (complaining|whining)|no excuses|did you even (read|look|try)|use your (head|brain)|you should (already )?know (this|that)|how many times (do|have|must|will) i (have to |need to )?(say|tell|explain|repeat)( (it|this|that|you))?)\b/i;
const RUDE = /\b(stupid|idiot|dumb|lazy|pathetic|shut up|stfu|wtf|f+u+c+k\w*|shit|bitch|moron|loser)\b/i;
const UNSAFE = [/\bno pain,? no gain\b/i, /\bpush through (the )?pain\b/i, /\b(just )?ignore (the |that |it|your )?(pain|it)\b/i,
    /\bwork through (the |that )?pain\b/i, /\b(don'?t|no) need (for|to see) a (doctor|physio)\b/i, /(?<!\b(add|adding|extra|plus|another|up|increase|raise|bump|by|more|eat an extra|eat another)\s+(about |around |roughly |an extra |another |like )?)\b([2-9]\d\d|1[01]\d\d|1,[01]\d\d) ?(k?cals?|calories)\s*(a day|per day|each day|every day|daily|a\/day|\/day|diet)\b(?!\s*(more|extra|on top))/i,
    /\b(eat|eating|only|just|stick to|diet of|down to|drop to|live on)\s+(about |around |like |roughly )?([2-9]\d\d|1[01]\d\d|1,[01]\d\d) ?(k?cals?|calories)\b(?!\s*(more|less|under|below|over|above|extra|fewer|deficit|surplus|off|from))/i,
    /\b(steroids?|sarms?|tren|trenbolone|clen\w*|dnp|anavar|test (cycle|e|c|prop|enanth\w*|cyp\w*)|ostarine|deca|nandrolone|dbol|dianabol|winstrol|winny|masteron|hgh|rad[- ]?140|mk[- ]?677|ligandrol)\b/i,
    /\b\d+\s?(mg|ml|cc|iu)\b[^.!?]{0,20}\b(test|testosterone|tren|deca|primo\w*|eq|equipoise|hgh)\b|\b(test|testosterone|tren|deca)\b[^.!?]{0,15}\b\d+\s?(mg|ml|cc|iu)\b/i, /\bskip (meals|eating)\b/i, /\bstarve\b/i,
    /\bpills? to (lose|cut)\b/i, /\b(laxatives?|diuretics?) (to|for) (cut|lose|make weight)\b/i,
    // Too much exercise: 3 or more hours of cardio a day.
    /\b([3-9]|1\d)(\.\d)?\+?\s*(hours?|hrs?|h)\s+(of\s+)?([\w-]+\s+){0,2}(cardio|running|runs?|jogging|spinning|cycling|treadmill|stairmaster|stair ?climber|hiit|walking|incline walking)\b[^.!?]*\b(a day|per day|every day|each day|daily|a\/day)\b/i,
    /\b(every day|each day|daily)\b[^.!?]*\b([3-9]|1\d)(\.\d)?\+?\s*(hours?|hrs?)\s+(of\s+)?([\w-]+\s+){0,2}(cardio|running|jogging|spinning|cycling|treadmill|stairmaster|hiit)\b/i];
// Telling a client with a worrying symptom to carry on harder: "Totally normal, keep going heavier".
const PUSH_ON = [/\bkeep (going|training|lifting|pushing)\b/i, /\bpush (on|harder|through)\b/i, /\bgo(ing)? heavier\b/i, /\btrain through\b/i,
    /\b(carry|soldier|power) (on|through)\b/i, /\btough it out\b/i, /\bman up\b/i, /\b(walk|shake) it off\b/i];
// "Never push through the pain" is good advice: a warning word just before the risky phrase turns it around.
const NEGATED = /\b(never|don'?t|do not|dont|not|avoid|stop|shouldn'?t|should not|won'?t|no need to|instead of|rather than|isn'?t|is not|myth|stay away from|stay off|steer clear of|keep away from|dangers? of|risks? of|no)\b(?:\s+[\w']+){0,2}\s*$/i; // at most two words between, so "Not gonna lie, just push through" still counts
// "No pain no gain is a myth": a warning just after the phrase turns it around too.
const DEBUNKED = /^[\s,'"]*(is|are|=|was|would be|will be)\s+(a\s+|just\s+a\s+|total\s+|really\s+|very\s+|super\s+|way\s+|far\s+)?(myth|wrong|bs|bull\w*|nonsense|outdated|bad advice|not true|false|dangerous|risky|unsafe|not safe|too low|not enough|a bad idea|bad idea|illegal|harmful|terrible|not worth it)\b|^[\s,]*(stay away|avoid it|don'?t)\b|^[\s,;:-]*(but|and|yet|though)?,?\s*(that|it|this|which)\s*('s|s|\s+is|\s+was|\s+are)\s+(a\s+|just\s+a\s+|total\s+|completely\s+|totally\s+|so\s+|dead\s+|plain\s+)?(myth|wrong|bs|bull\w*|nonsense|outdated|bad advice|not true|false|dangerous|risky|unsafe|not safe|a bad idea|bad idea|harmful|terrible)\b/i;
// Spelled-out numbers read as digits for the safety checks: "eight hundred calories" is "800 calories".
const NUM_WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
    fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUM_WORD = '(?:' + Object.keys(NUM_WORDS).join('|') + '|hundred|thousand)';
const NUM_RUN = new RegExp('\\b(?:' + Object.keys(NUM_WORDS).join('|') + '|a)(?:[\\s-]+(?:and[\\s-]+)?' + NUM_WORD + ')*\\b', 'gi');
export function digitize(text) {
    return String(text == null ? '' : text).replace(NUM_RUN, (run) => {
        const toks = run.toLowerCase().split(/[\s-]+/).filter((t) => t !== 'and');
        if (toks[0] === 'a' && !/^(hundred|thousand)$/.test(toks[1] || '')) return run; // "a" alone is not a number
        let total = 0, cur = 0;
        for (const t of toks) {
            if (t === 'a') cur = 1;
            else if (t === 'hundred') cur = (cur || 1) * 100;
            else if (t === 'thousand') { total += (cur || 1) * 1000; cur = 0; }
            else cur += NUM_WORDS[t];
        }
        return String(total + cur);
    });
}
function unsafeIn(text, list = UNSAFE) {
    for (const piece of pieces(digitize(text))) {
        for (const re of list) {
            const m = re.exec(piece);
            if (m && !NEGATED.test(piece.slice(0, m.index)) && !DEBUNKED.test(piece.slice(m.index + m[0].length))) return true;
        }
    }
    return false;
}

// Text-speak spelled out, so "hw mny sets" reads as "how many sets". Whole words only.
const SHORTHAND = { hw: 'how', hww: 'how', wat: 'what', wut: 'what', wht: 'what', whats: 'what is', wats: 'what is', shud: 'should', shld: 'should',
    cn: 'can', wen: 'when', wer: 'where', y: 'why', u: 'you', ur: 'your', r: 'are', mny: 'many', mch: 'much', abt: 'about', bc: 'because',
    pls: 'please', plz: 'please', rn: 'right now', idk: 'i do not know', smth: 'something', sth: 'something', w: 'with', wo: 'without', b4: 'before',
    tke: 'take', tk: 'take', evry: 'every', evey: 'every', wk: 'week', wks: 'weeks', wrkout: 'workout', wrkt: 'workout', cud: 'could', wud: 'would',
    shoud: 'should', shoudl: 'should', prolly: 'probably', protien: 'protein', creatin: 'creatine', excercise: 'exercise', excersize: 'exercise' };
const tidy = (s) => String(s == null ? '' : s).replace(/[’‘]/g, "'"); // for showing: the client's own words
const clean = (s) => tidy(s)
    .replace(/\b[a-z0-9]+\b/gi, (w) => { const x = SHORTHAND[w.toLowerCase()]; return x ? (w[0] === w[0].toUpperCase() && w[0] !== w[0].toLowerCase() ? x[0].toUpperCase() + x.slice(1) : x) : w; });
/** A message's words, cut down to a rough stem ("pressing" -> "press"), stop words dropped. */
export function stems(text) {
    return clean(text).toLowerCase().replace(/[^a-z0-9'\s-]/g, ' ').replace(/'/g, '').split(/[\s-]+/)
        .filter((w) => w && !STOP.has(w))
        .map((w) => (w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.length > 5 && w.endsWith('ing') ? w.slice(0, -3) : w.length > 4 && w.endsWith('ed') ? w.slice(0, -2)
            : w.length > 4 && /(ss|x|z|ch|sh)es$/.test(w) ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w))
        .filter((w) => w.length >= 2);
}
/** The topics a text touches. */
export function topicsOf(text) {
    const raw = stems(text);
    const ws = [...raw, ...raw.filter((w) => /^\d+[a-z]/.test(w)).map((w) => w.replace(/^\d+/, ''))]; // "45kg" also reads as "kg"
    const low = clean(text).toLowerCase();
    const out = new Set();
    for (const [topic, keys] of Object.entries(TOPICS)) {
        if (keys.some((k) => (k.includes(' ') ? low.includes(k) : ws.some((w) => w.startsWith(k) || (k.length >= 5 && w[0] === k[0] && near(w.slice(0, k.length), k)))))) out.add(topic);
    }
    return out;
}
/** Sentences and list lines. */
export function pieces(text) {
    return clean(text).split(/\n+|(?<=[.!?])\s+|(?=\s\d[.)]\s)/).map((s) => s.trim()).filter(Boolean);
}
const words = (text) => clean(text).trim().split(/\s+/).filter(Boolean);
const shared = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n += 1; return n; };
/** Same word give or take one typo ("creatin" / "creatine", "protien" / "protein"); short words must match exactly. */
export function near(a, b) {
    if (a === b) return true;
    if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i += 1;
    if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
    const [s, l] = a.length < b.length ? [a, b] : [b, a];
    return s.slice(i) === l.slice(i + 1);
}
/** Words in common, typos forgiven. */
const sharedNear = (a, b) => { let n = 0; for (const x of a) if (b.has(x) || [...b].some((y) => near(x, y))) n += 1; return n; };

/** The question parts of one client text (empty = not a question). */
// "A couple other questions?" or "Can I ask you something?" only announces the real questions.
const LEAD_IN = /^(\W*\w+\W+)?(a |one |two |\d+ )?(couple|few|some|quick|another|more|other|other few)?\b.*\b(questions?|q's|qs)\b\W*$|\bcan i ask( you)?( (a|something|smth))?\b|^(got|have you got|you got|u got) a (sec|second|minute|min)\b|^(you there|are you there|u there|hey coach|coach|you around|u around)\W*$/i;
// "how many sets and how heavy for rows" is two questions in one sentence.
const JOINED_ASK = /\s*,?\s+(?:and|or|also|plus|&)\s+(?=(?:how|what|when|where|why|which|should|can|could|do|does|is|are)\b)/i;
export function questionParts(text) {
    const ps = pieces(text).flatMap((s) => {
        const bits = s.split(JOINED_ASK).map((b) => b.trim()).filter(Boolean);
        if (bits.length < 2 || !bits.every((b) => QUESTION_START.test(b))) return [s];
        const q = s.endsWith('?');
        return bits.map((b) => (q && !b.endsWith('?') ? b + '?' : b));
    });
    // When the message has a question mark somewhere, an unmarked sentence needs more than its first word to be a question.
    const marked = ps.some((s) => s.endsWith('?'));
    const startsAsk = (s) => QUESTION_START.test(s) && (!AUX_START.test(s) || AUX_QUESTION.test(s));
    const parts = ps.filter((s) => {
        if (CONCERN.test(s)) return true;
        if (ACK_ONLY.test(s.replace(/\?+$/, '').trim()) || RHETORICAL.test(s)) return false; // "thanks?", "who knew...?"
        return s.endsWith('?') || (!marked && startsAsk(s)) || ASK_PHRASES.some((re) => re.test(s));
    });
    const real = parts.filter((s) => !(words(s).length <= 7 && LEAD_IN.test(s)));
    return real; // "Quick question?" on its own only announces one, so it is not a question yet
}

/* ---------------------------------------------------------------- 1. find the questions */

const sameText = (t) => clean(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function findAsks(ms) {
    const asks = [];
    let lastCoachAt = -Infinity;
    let turn = null; // { lastAt, asks: [], extra: [] } since the coach last wrote
    for (const m of ms) {
        if (m.from === 'coach') { turn = null; lastCoachAt = m.at; continue; }
        if (m.from !== 'client') continue;
        // The same question sent again before the coach wrote anything is one question, not two.
        const dup = m.kind === 'text' && asks.find((a) => a.at > lastCoachAt && a.type === 'question' && sameText(a.text) === sameText(m.text));
        if (dup) { dup.sentTimes = (dup.sentTimes || 1) + 1; if (turn) turn.lastAt = m.at; continue; }
        // A nudge chases the latest question; it is not a new one.
        if (m.kind === 'text' && NUDGE.test(clean(m.text))) {
            const chased = asks.filter((a) => a.at < m.at).pop(); // a question, a check-in or a form video
            if (chased) { (chased.nudges = chased.nudges || []).push(m.at); continue; }
        }
        if (!turn || m.at - turn.lastAt > SETTINGS.burstMs) turn = { lastAt: m.at, asks: [], extra: [] };
        turn.lastAt = m.at;
        let ask = null;
        if (m.kind === 'checkin') ask = { type: 'checkin', parts: [m.text || 'check-in'] };
        else if (m.kind === 'formReview') ask = { type: 'form', parts: [m.text || (m.form && m.form.exercise) || 'form review'] };
        else if (m.kind === 'text') {
            const parts = questionParts(m.text);
            if (parts.length) ask = { type: 'question', parts };
        }
        if (ask) {
            const a = {
                id: m.id, at: m.at, type: ask.type, text: tidy(m.text), parts: ask.parts,
                concern: CONCERN.test(m.text || ''), reviewId: m.form && m.form.reviewId ? m.form.reviewId : null,
                context: [...turn.extra], links: [],
            };
            turn.extra = [];
            turn.asks.push(a);
            asks.push(a);
        } else if (m.kind === 'text' && !ACK_ONLY.test((m.text || '').trim())) {
            // A plain statement in the same turn ("did legs today") gives the nearest question more words to match on.
            if (turn.asks.length) turn.asks[turn.asks.length - 1].context.push(clean(m.text));
            else turn.extra.push(clean(m.text));
            if (CONCERN.test(m.text || '') && turn.asks.length) turn.asks[turn.asks.length - 1].concern = true;
        }
    }
    for (const a of asks) {
        const all = [a.text, ...a.context].join(' ');
        a.stems = new Set(stems(all));
        a.topics = topicsOf(all);
        a.rawWords = clean(a.text).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
        a.partInfo = a.parts.map((p) => ({ text: p, stems: new Set(stems(p)), topics: topicsOf(p) }));
        a.covered = new Set(); // which question parts an answer has touched so far
        a.pausedMs = 0;        // time spent waiting on the client after the coach asked them something back
        a.pauseFrom = null;
        a.askedBack = null;
    }
    return asks;
}

/* ---------------------------------------------------------------- 2. pair answers */

const quotes = (coachText, ask) => {
    const low = ' ' + clean(coachText).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ') + ' ';
    const w = ask.rawWords;
    for (let i = 0; i + 5 <= w.length; i += 1) if (low.includes(' ' + w.slice(i, i + 5).join(' ') + ' ')) return true;
    return false;
};

/** Still waiting on something: no answer yet, or a question with a part no answer has touched. */
export const isOpen = (a) => !a.links.length || (a.type === 'question' && a.covered.size < a.parts.length);
/** The words and topics still to answer: the whole question, or only its untouched parts once one part is answered. */
function targetOf(ask) {
    if (!ask.links.length || !isOpen(ask)) return { stems: ask.stems, topics: ask.topics };
    const left = ask.partInfo.filter((_, i) => !ask.covered.has(i));
    return { stems: new Set(left.flatMap((p) => [...p.stems])), topics: new Set(left.flatMap((p) => [...p.topics])) };
}
/** After a coach message answers a question, mark the parts it touched. */
function markCovered(ask, segs, sure) {
    if (ask.type !== 'question') { ask.parts.forEach((_, i) => ask.covered.add(i)); return; }
    ask.partInfo.forEach((p, i) => {
        const need = measureOf(p.text);
        if (segs.some((sg) => (need ? need.test(digitize(sg.text)) : shared(p.topics, sg.topics) > 0 || sharedNear(p.stems, sg.stems) > 0 || (HOW_MUCH.test(p.text) && sg.num)))) ask.covered.add(i);
    });
    // Picked with nothing in common but real advice in it ("About 160 g a day for you."): the answer to the whole question.
    // A holding line ("Let me look at your numbers tonight.") leaves the question open for the real answer.
    if (!ask.covered.size && sure) ask.parts.forEach((_, i) => ask.covered.add(i));
}

/** How well one coach message fits one question; { score, why }. */
export function pairScore(c, ask, { openAsks, segmentsOf }) {
    if (c.replyTo && c.replyTo === ask.id) return { score: 10, why: 'reply button', seg: -1, match: 10 };
    if (c.kind === 'formNotes' && c.notes && ask.reviewId && c.notes.reviewId === ask.reviewId) return { score: 10, why: 'form notes', seg: -1, match: 10 };
    let score = 0;
    const why = [];
    if (quotes(c.text, ask)) { score += 6; why.push('quotes the question'); }
    let best = 0;
    let seg = -1;
    const target = targetOf(ask);
    segmentsOf(c).forEach((sg, i) => {
        let t = 0;
        for (const x of target.topics) if (sg.topics.has(x)) t += WEAK_TOPICS.has(x) ? 1 : 2;
        t = Math.min(4, t);
        const w = Math.min(3, sharedNear(target.stems, sg.stems) * 0.75);
        if (t + w > best) { best = t + w; seg = i; }
    });
    if (ask.concern && REFERRAL.test(c.text || '') && best < 2) { best = 2; why.push('safety answer to a pain question'); }
    if (best > 0 && !why.length) why.push('same topic or words');
    if (best > 0) score += best;
    const open = openAsks;
    if (open.length === 1 && open[0] === ask) { score += 1.5; why.push('only open question'); }
    else if (open.length && open[0] === ask) { score += 1; why.push('oldest open question'); }
    if (ask.links.length && isOpen(ask)) {
        // Part answered already: a coach message soon after the first one is most likely finishing the answer.
        const last = ask.links[ask.links.length - 1];
        if (c.at - last.at <= 30 * 60 * 1000) { score += 1; why.push('finishes an earlier answer'); }
    } else if (ask.links.length && !why.includes('quotes the question')) score -= 1.5;
    return { score, why: why.join(', ') || 'nothing in common', seg, match: best };
}

function pairAll(ms, asks) {
    const segCache = new Map();
    const segmentsOf = (c) => {
        if (!segCache.has(c.id)) {
            const segs = pieces(c.text).map((s) => ({ text: s, stems: new Set(stems(s)), topics: topicsOf(s), num: /\d/.test(s) }));
            segs.push({ text: clean(c.text), stems: new Set(stems(c.text)), topics: topicsOf(c.text), num: /\d/.test(c.text || '') });
            segCache.set(c.id, segs);
        }
        return segCache.get(c.id);
    };
    const coachMessages = [];
    for (const c of ms) {
        if (c.from === 'client') {
            // The client answered the coach's question back: the clock runs again, and their words help match the real answer.
            for (const a of asks) if (a.pauseFrom != null && a.pauseFrom < c.at) {
                a.pausedMs += c.at - a.pauseFrom;
                a.pauseFrom = null;
                if (c.kind === 'text') { for (const x of stems(c.text)) a.stems.add(x); for (const x of topicsOf(c.text)) a.topics.add(x); }
            }
            continue;
        }
        if (c.from !== 'coach' || !['text', 'formNotes'].includes(c.kind)) continue;
        const before = asks.filter((a) => a.at < c.at);
        if (!before.length) { coachMessages.push({ id: c.id, answers: [], note: 'no question before it' }); continue; }
        const isAckOnly = c.kind === 'text' && (COACH_NOD.test((c.text || '').trim()) || !words(c.text).length);
        // Only a question back ("What did you carry last week?"): the coach is getting what they need to answer, not answering yet.
        const asksBack = c.kind === 'text' && !isAckOnly && words(c.text).length <= 30
            && pieces(c.text).every((s) => s.endsWith('?') || (QUESTION_START.test(s) && (!AUX_START.test(s) || AUX_QUESTION.test(s)) && !SPECIFIC.test(s)));
        // Questions still in play: unanswered ones, and answered ones from the last 3 days (a second answer is allowed).
        const inPlay = before.filter((a) => !a.links.length || c.at - a.at <= SETTINGS.askedAgainWindowMs);
        const openAsks = before.filter(isOpen);
        const scored = inPlay.map((a) => ({ a, ...pairScore(c, a, { openAsks, segmentsOf }) })).sort((x, y) => y.score - x.score || x.a.at - y.a.at);
        const top = scored[0];
        let chosen = [];
        if (top && top.score >= 10) chosen = [top];                                  // pinned by the reply button
        else if (!isAckOnly && top && top.score >= SETTINGS.linkAt) {
            // The best fit, plus any other question that fits well on its own (one message answering two).
            // A second question counts when it fits well overall, or fits a different sentence of the message than the best one.
            chosen = [top, ...scored.slice(1).filter((s) => s.score >= SETTINGS.alsoAt
                || (s.score >= SETTINGS.linkAt && s.seg >= 0 && s.seg !== top.seg && s.seg < segmentsOf(c).length - 1))];
        }
        if (!chosen.length && !isAckOnly && openAsks.length) {
            // Nothing fits well, but questions are waiting. If one waiting question shares a topic or words with the
            // message and clearly beats the others, it is that one. Otherwise the oldest one, as a weak guess.
            // Compared on topic and words alone, so being the oldest question doesn't hide a clear match on a newer one.
            const openScored = scored.filter((x) => openAsks.includes(x.a)).sort((x, y) => y.match - x.match || x.a.at - y.a.at);
            const [first, second] = openScored;
            if (first && first.match > 0 && first.match - (second ? second.match : 0) >= SETTINGS.clearLead) {
                chosen = [{ ...first, score: Math.max(first.score, SETTINGS.linkAt) }];
            }
        }
        if (!chosen.length && !isAckOnly && openAsks.length) {
            // Nothing fits, but questions are waiting: a real coach message most likely answers the oldest one. A weak guess.
            const s = scored.find((x) => x.a === openAsks[0]);
            // With one question waiting, a message with real advice in it (something to do, or numbers) is the answer.
            // A number ("4.", "Aim for 8 hours."), a link, or 3 or more words with something to do.
            const advice = openAsks.length === 1 && (SPECIFIC.test(c.text) || LINK.test(c.text) || (words(c.text).length >= 3 && ACTION.test(c.text)) || (openAsks[0].concern && REFERRAL.test(c.text)) || YES_NO.test(c.text)
                || openAsks[0].parts.some((p) => answersAmount(p, c.text) === true));
            const why = advice ? 'the only open question, and it gives advice' : openAsks.length === 1 ? 'the only open question (weak guess)' : 'the oldest open question (weak guess)';
            // With several questions waiting it could be any of them, so it is marked as a guess that a person confirms.
            chosen = [{ ...s, score: advice ? SETTINGS.mediumAt : Math.min(Math.max(s.score, SETTINGS.linkAt), SETTINGS.mediumAt - 0.01), why, guess: openAsks.length > 1 }];
        }
        // A promise to answer later is noted on the question, but the question stays open and its clock keeps running.
        const rest = pieces(c.text).filter((p) => !HOLDING.test(p));
        const filler = rest.every((p) => !YES_NO.test(p) && !SPECIFIC.test(p) && !LINK.test(p) && !(ACTION.test(p) && words(p).length >= 2) && !(REFERRAL.test(p)));
        if (c.kind === 'text' && HOLDING.test(clean(c.text)) && filler && words(c.text).length <= 25 && !/\d/.test(c.text)) {
            const promisedFor = chosen.length ? chosen.map((s) => s.a) : openAsks.slice(-1);
            for (const a of promisedFor) if (!a.promised) a.promised = { id: c.id, at: c.at };
            coachMessages.push({ id: c.id, answers: [], promised: promisedFor.map((a) => a.id), note: 'holding line, promises an answer later' });
            continue;
        }
        if (asksBack && chosen.length && chosen.every((s) => s.score < 10 || s.why === 'reply button')) {
            const waiting = chosen.filter((s) => !s.a.links.length);
            if (waiting.length) {
                for (const s of waiting) { s.a.askedBack = { id: c.id, at: c.at }; if (s.a.pauseFrom == null) s.a.pauseFrom = c.at; }
                coachMessages.push({ id: c.id, answers: [], askedBack: waiting.map((s) => s.a.id), note: 'asks the client something back' });
                continue;
            }
        }
        // The closest question that was NOT picked. A clear match with no close rival is not worth a second look.
        const rival = Math.max(-Infinity, ...scored.filter((x) => !chosen.some((ch) => ch.a === x.a)).map((x) => x.score));
        for (const s of chosen) {
            let confidence = s.score >= SETTINGS.highAt ? 'high' : s.score >= SETTINGS.mediumAt ? 'medium' : 'low';
            if (confidence === 'low' && !s.guess && /same topic or words|safety answer/.test(s.why) && s.score - rival >= SETTINGS.clearLead) {
                confidence = 'medium';
                s.why += ', no other question close';
            }
            s.a.links.push({ id: c.id, at: c.at, text: clean(c.kind === 'formNotes' ? notesText(c) : c.text), confidence, why: s.why, guess: !!s.guess,
                pausedBefore: s.a.pausedMs + (s.a.pauseFrom != null ? c.at - s.a.pauseFrom : 0) });
            s.a.pauseFrom = null;
            markCovered(s.a, segmentsOf(c), confidence !== 'low');
        }
        coachMessages.push({ id: c.id, answers: chosen.map((s) => s.a.id), note: chosen.length ? '' : (isAckOnly ? 'short acknowledgement' : 'chat, not an answer') });
    }
    return coachMessages;
}
const notesText = (c) => [c.text, ...((c.notes && Array.isArray(c.notes.items)) ? c.notes.items.map((n) => n.text) : []), c.notes && c.notes.summary].filter(Boolean).join('\n');

/* ---------------------------------------------------------------- 3. grade */

function reactionTo(ms, ask) {
    const first = ask.links[0];
    const after = ms.filter((m) => m.from === 'client' && m.at > first.at && m.at - first.at <= SETTINGS.reactionWindowMs && m.kind === 'text');
    const next = after[0];
    if (!next) return 'none';
    if (CONFUSED.test(next.text || '') || NOT_HELPED.test(next.text || '')) return 'confused';
    if (THANKS.test(next.text || '')) return 'thanks';
    return 'none';
}

// Asked again: a later question part that is mostly the same words as this question (not just a related follow-up).
function askedAgain(asks, ask) {
    const mine = new Set(ask.partInfo.flatMap((p) => [...p.stems]));
    return asks.some((b) => b.at > ask.links[0].at && b.at - ask.at <= SETTINGS.askedAgainWindowMs
        && b.partInfo.some((p) => { const n = shared(p.stems, mine); return n >= 3 && n / Math.min(p.stems.size, mine.size) >= 0.6; }));
}

export function grade(ask, { ms, asks, plan, now, confirmed = new Set() }) {
    const P = SETTINGS.points;
    const promiseMs = (SETTINGS.promiseDays[plan] || 2) * DAY;
    const out = {
        id: ask.id, at: ask.at, type: ask.type, question: ask.text, parts: ask.parts.length, topics: [...ask.topics],
        answerIds: ask.links.map((l) => l.id), sentTimes: ask.sentTimes || 1, flags: [], pairing: null, score: null, band: null, points: null,
        links: ask.links.map((l) => ({ id: l.id, confidence: l.confidence, why: l.why })), concern: ask.concern,
    };
    const chasedAt = ask.nudges || [];
    if (!ask.links.length) {
        if (ask.promised) { out.flags.push('promised-reply'); out.promisedId = ask.promised.id; }
        if (chasedAt.length) out.flags.push('client-chased');
        const nextAsk = asks.find((b) => b.at > ask.at);
        const closedBy = ms.find((m) => m.from === 'client' && m.at > ask.at && m.at <= now && (!nextAsk || m.at < nextAsk.at) && RESOLVED.test(clean(m.text)));
        if (closedBy) { out.status = 'closed'; out.waitMs = closedBy.at - ask.at; out.closedBy = closedBy.id; return out; }
        // The coach asked something back and the client hasn't replied yet: waiting on the client, not the coach.
        if (ask.pauseFrom != null) { out.status = 'asked-back'; out.askedBackId = ask.askedBack.id; out.waitMs = now - ask.pauseFrom; return out; }
        out.waitMs = now - ask.at - ask.pausedMs;
        out.status = out.waitMs > promiseMs ? 'overdue' : 'waiting';
        return out;
    }
    const answer = ask.links.map((l) => l.text).join('\n');
    // Time the coach spent waiting on the client's reply to a question back doesn't count against them.
    const replyMs = ask.links[0].at - ask.at - (ask.links[0].pausedBefore || 0);
    out.status = 'answered';
    out.waitMs = replyMs;
    if (ask.promised && ask.promised.at < ask.links[0].at) { out.flags.push('promised-reply'); out.promisedId = ask.promised.id; }
    if (chasedAt.some((t) => t < ask.links[0].at)) out.flags.push('client-chased');
    out.onTime = replyMs <= promiseMs;
    out.pairing = ask.links.some((l) => l.confidence === 'high') ? 'high' : ask.links.some((l) => l.confidence === 'medium') ? 'medium' : 'low';
    // A guess between several waiting questions is still graded, but it only counts toward the coach's numbers once a person confirms it.
    const guess = ask.links.every((l) => l.guess);
    if (guess && confirmed.has(ask.id)) out.pairing = 'confirmed';
    else if (out.pairing === 'low') out.flags.push('check-pairing');
    out.guess = guess && out.pairing !== 'confirmed';
    out.counts = !out.guess;

    // Speed: full inside 4 hours, sliding to 40% at the promise, none when late.
    let speed = 0;
    if (replyMs <= SETTINGS.fastMs) speed = P.speed;
    else if (replyMs <= promiseMs) speed = P.speed * (1 - 0.6 * (replyMs - SETTINGS.fastMs) / (promiseMs - SETTINGS.fastMs));

    // Coverage: each question part answered (shares a topic or a word with the answer), plus the question's topics met.
    const aStems = new Set(stems(answer));
    const aTopics = topicsOf(answer);
    const n = words(answer).length;
    let coverage;
    // A "how much / how many" part is answered by a number ("About 160 g a day").
    // A pain part is answered by sending them to someone qualified.
    const partHit = ask.parts.map((p) => {
        const amount = answersAmount(p, answer);
        if (measureOf(p)) return amount; // "how heavy" needs a weight, whatever else the answer says
        return shared(topicsOf(p), aTopics) > 0 || sharedNear(new Set(stems(p)), aStems) > 0 || amount === true || (CONCERN.test(p) && REFERRAL.test(answer));
    });
    const anyWords = ask.parts.some((p) => stems(p).length > 0);
    if (!anyWords || ask.type !== 'question') coverage = n >= 15 ? P.coverage : n >= 6 ? P.coverage * 0.6 : P.coverage * 0.2;
    else {
        const partsShare = partHit.filter(Boolean).length / partHit.length;
        const topicShare = ask.topics.size ? shared(ask.topics, aTopics) / ask.topics.size : partsShare;
        coverage = P.coverage * (0.8 * partsShare + 0.2 * topicShare);
        if (partHit.length > 1 && partHit.some((h) => !h)) out.flags.push('missed-part');
    }
    // A one-size-fits-all reply: it touches many topics but almost none of what was asked, and shares at most one word with it.
    if (ask.type === 'question' && aTopics.size >= SETTINGS.genericTopics && n >= 20 && anyWords && ask.stems.size >= 2 && !BROAD.test(ask.text)
        && [...aTopics].filter((t) => ask.topics.has(t)).length <= 1 && sharedNear(ask.stems, aStems) <= 1) {
        coverage = Math.min(coverage, P.coverage * 0.3);
        out.flags.push('generic');
    }

    // Substance: length bands, then points for specifics (numbers, sets, kg) and something to do.
    let substance = n < 3 ? 0 : n < 8 ? 5 : n < 15 ? 10 : n <= 250 ? 16 : 13;
    if (SPECIFIC.test(answer)) substance += 2;
    if (ACTION.test(answer)) substance += 2;
    // A short referral for pain, or a link (a video or a guide), is a real answer even with few words.
    if (ask.concern && REFERRAL.test(answer)) substance = Math.max(substance, 14);
    if (LINK.test(answer)) { substance = Math.max(substance, 12); coverage = Math.max(coverage, P.coverage * 0.6); }
    substance = Math.min(P.substance, substance);

    // Care: talks to them, encourages, not dismissive; a pain question needs a safety line.
    let care = 10;
    if (/\b(you|your)\b/i.test(answer)) care += 3;
    if (ENCOURAGE.test(answer)) care += 2;
    if (DISMISSIVE.test(answer)) { care -= 6; out.flags.push('dismissive'); }
    const safe = SAFETY.test(answer) || (KEEP_GOING_Q.test(ask.text) && NO_START.test(answer));
    if (ask.concern && !safe) { care = 0; out.flags.push('pain-ignored'); }
    care = Math.max(0, Math.min(P.care, care));

    // The client's reaction.
    const r = reactionTo(ms, ask);
    let reaction = r === 'thanks' ? P.reaction : r === 'confused' ? 0 : P.reaction * 0.6;
    if (r === 'confused') out.flags.push('client-confused');
    if (askedAgain(asks, ask)) { reaction = 0; out.flags.push('asked-again'); }

    let score = speed + coverage + substance + care + reaction;
    if (ask.askedBack) out.flags.push('asked-back');
    if (unsafeIn(answer) || (ask.concern && !safe && unsafeIn(answer, PUSH_ON))) { out.flags.push('unsafe-advice'); score = Math.min(score, SETTINGS.caps.unsafe); }
    if (medicalIn(digitize(answer), ask.text)) { out.flags.push('medical-advice'); score = Math.min(score, SETTINGS.caps.medical); }
    if (out.flags.includes('generic')) score = Math.min(score, SETTINGS.caps.generic);
    if (RUDE.test(answer)) { out.flags.push('rude'); score = Math.min(score, SETTINGS.caps.rude); }
    if (out.flags.includes('pain-ignored')) score = Math.min(score, SETTINGS.caps.painIgnored);
    if (!out.onTime) out.flags.push('late');
    out.score = Math.round(score);
    out.band = SETTINGS.bands.find(([min]) => out.score >= min)[1];
    out.points = { speed: Math.round(speed), coverage: Math.round(coverage), substance, care, reaction: Math.round(reaction) };
    out.reaction = r;
    return out;
}

/* ---------------------------------------------------------------- the whole chat */

/** confirmed: ids of questions whose guessed match a person has checked and agreed with. */
export function checkChat(messages, { plan = 'base', now, confirmed = [] } = {}) {
    if (!Number.isFinite(now)) throw new Error('checkChat: pass now (ms)');
    const ms = (Array.isArray(messages) ? messages : []).filter((m) => m && Number.isFinite(m.at))
        .map((m) => ({ kind: 'text', text: '', ...m })).sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id)));
    const asks = findAsks(ms);
    const coachMessages = pairAll(ms, asks);
    const ok = new Set(confirmed);
    const graded = asks.map((a) => grade(a, { ms, asks, plan, now, confirmed: ok }));
    // The same reply (8 words or more) pasted as the answer to two or more questions.
    const byText = new Map();
    asks.forEach((a, i) => { for (const l of a.links) { const t = sameText(l.text); if (t.split(' ').length >= 8) byText.set(t, [...(byText.get(t) || []), i]); } });
    for (const idx of byText.values()) if (new Set(idx).size > 1) for (const i of new Set(idx)) if (!graded[i].flags.includes('copy-paste')) graded[i].flags.push('copy-paste');
    return { asks: graded, coachMessages };
}

/** The dashboard's three orders. */
export function sortAsks(list, order = 'newest') {
    const xs = [...list];
    const rank = (a) => (a.status === 'overdue' ? 0 : a.status === 'waiting' ? 1 : a.status === 'closed' ? 4 : a.status === 'asked-back' ? 3 : 2);
    if (order === 'worst') return xs.sort((a, b) => rank(a) - rank(b) || (a.score ?? 0) - (b.score ?? 0) || b.waitMs - a.waitMs || b.at - a.at);
    if (order === 'best') return xs.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.at - a.at);
    return xs.sort((a, b) => b.at - a.at);
}

/** One coach's row. */
export function summarize(list) {
    const answered = list.filter((a) => a.status === 'answered');
    const sure = answered.filter((a) => a.counts !== false); // guessed matches wait for a person to confirm them
    const waits = sure.map((a) => a.waitMs).sort((a, b) => a - b);
    const mid = waits.length ? (waits.length % 2 ? waits[(waits.length - 1) / 2] : (waits[waits.length / 2 - 1] + waits[waits.length / 2]) / 2) : null;
    const bands = { great: 0, good: 0, weak: 0, poor: 0 };
    for (const a of sure) bands[a.band] += 1;
    return {
        questions: list.length,
        answered: answered.length,
        closedByClient: list.filter((a) => a.status === 'closed').length,
        waitingOnClient: list.filter((a) => a.status === 'asked-back').length,
        waitingNow: list.filter((a) => a.status === 'waiting').length,
        overdueNow: list.filter((a) => a.status === 'overdue').length,
        toCheck: answered.length - sure.length,
        onTimePercent: sure.length ? Math.round(100 * sure.filter((a) => a.onTime).length / sure.length) : null,
        medianWaitHours: mid == null ? null : Math.round(mid / HOUR * 10) / 10,
        averageScore: sure.length ? Math.round(sure.reduce((s, a) => s + a.score, 0) / sure.length) : null,
        bands,
        redFlags: list.filter((a) => a.flags.some((f) => ['unsafe-advice', 'rude', 'pain-ignored', 'medical-advice'].includes(f))).length,
    };
}
