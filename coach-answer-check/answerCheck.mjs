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
    caps: { unsafe: 30, rude: 40, painIgnored: 45, medical: 45, generic: 45, late: 60, confused: 65 },
    bands: [[85, 'great'], [70, 'good'], [50, 'weak'], [0, 'poor']],
    nearLine: 2,                       // a score this close to the good or weak line (70, 50) is marked "Check me"
    checkLines: [70, 50],              // 85 isn't one: most good answers land near it, and a thanks from the client is what tips it
    manyOpen: 3,                       // this many questions waiting at once makes the match a guess worth checking
});

/** Bump when the rules change, so saved reports say which rules gave the score. */
export const RULES_VERSION = '13';

const DAY = 24 * 60 * 60 * 1000;
// Extra words an admin adds on the page (no code change): { health, safety, unsafe, dismissive, rude, cursing }, each a list of words or phrases.
// They add to the built-in lists for one checkChat call.
export const WORD_LISTS = Object.freeze(['health', 'safety', 'unsafe', 'dismissive', 'rude', 'cursing']);
let EXTRA = {};
const NEVER = { test: () => false, exec: () => null, source: '(?!)' };
function compileWords(lists) {
    const out = {};
    for (const k of WORD_LISTS) {
        const xs = ((lists && lists[k]) || []).map((w) => String(w).trim().toLowerCase()).filter(Boolean)
            .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'));
        out[k] = xs.length ? new RegExp('\\b(' + xs.join('|') + ')\\b', 'i') : NEVER;
    }
    return out;
}
EXTRA = compileWords({});
const HOUR = 60 * 60 * 1000;

/* ---------------------------------------------------------------- words */

const STOP = new Set(('a an the and or but if so to of in on at for with from by as is are am was were be been being it its '
    + 'this that these those i me my mine you your yours we our us he she they them their his her im ive id ill youre '
    + 'do does did doing done have has had having can could should would will shall may might must just really very '
    + 'not no yes ok okay hey hi hello thanks thank also too then than there here what when where why how who which '
    + 'about any some more most much many get got go going want wanted need know think thought like make feel today '
    + 'yesterday tomorrow week day still again now one bit lot little maybe sure good great well right yeah yep up').split(' '));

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
    cardio: ['cardio', 'run', 'jog', 'sprint', 'walk', 'conditioning', 'bike', 'cycl', 'row machine', 'steps', 'hiit', 'swim'],
    pain: ['pain', 'hurt', 'injur', 'sharp', 'swell', 'numb', 'tingl', 'strain', 'sprain', 'tendon', 'elbow', 'ache', 'aching', 'tweak', 'lower back', 'back pain', 'spasm', 'dizz'],
    illness: ['sick', 'cold', 'flu', 'fever', 'cough', 'sneez', 'virus', 'covid', 'congest', 'chest', 'illness', 'bug', 'stomach', 'throat', 'unwell', 'nause', 'migraine'],
    form: ['form', 'technique', 'cue', 'video', 'film', 'record', 'clip', 'posture', 'brace', 'depth', 'grip width', 'stance'],
    checkin: ['checkin', 'check', 'progress', 'photo'],
});

// Topics so common in coaching that sharing one says little on its own.
const WEAK_TOPICS = new Set(['volume', 'program', 'checkin']);

const QUESTION_START = /^(how|what|when|where|why|who|which|should|shall|can|could|would|will|is|are|am|do|does|did|was|were|have|has|any|anyone|isnt|arent|dont|doesnt|cant|wont)\b/i;
const ASK_PHRASES = [/\blet me know\b/i, /\b(can|could|would) you\b/i, /\bnot sure\b/i, /\bwondering\b/i, /\bthoughts\b/i,
    /\bany (tips|advice|ideas)\b/i, /\bhelp\b/i, /\badvice\b/i, /\bconfused\b/i, /\bwhat do you think\b/i, /\bshould i\b/i,
    /\bis (it|this|that) (ok|okay|fine|normal|bad)\b/i, /\bidk (if|what|how)\b/i,
    /\b(i )?(need|want|would like|'?d like) to know\b/i, /\b(not sure|unsure|wondering|wonder) (if|whether|what|how|when)\b/i, /\btell me (if|whether|what|how)\b/i];
const BODY = '(?:back|knee|shoulder|elbow|wrist|hip|neck|ankle|hamstring|forearm|finger|hand|foot|feet|calf|groin|bicep|tricep|pec|chest|leg|arm)s?';
// Pain said without the word pain: "my lower back has been killing me", "my knee is aching", "tweaked my wrist".
const BODY_PAIN = new RegExp('\\b' + BODY + '\\b[^.!?]{0,30}\\b(killing me|kills me|aching|aches|achy|throbbing|locked up|giving out|gave out|messed up|acting up|flared? up|on fire|pinching|pinches|pinched|twinges?|twinging|clicks? and hurts?)\\b'
    + '|\\b(killing|wrecked|messed up|tweaked|pulled|hurt|jacked up) (my|a|the) (lower |upper |left |right )?' + BODY + '\\b|\\b(spasms?|throbbing|pulled a muscle)\\b', 'i');
const CONCERN_WORDS = /\b(tore|torn|tear(ed)? (something|a muscle|my|it)|something (popped|snapped|tore|went)|snapped|pain|painful|hurts?|hurting|injur\w*|sharp|swell\w*|swollen|numb\w*|tingl\w*|dizz\w*|faint\w*|passed out|black(ed)? out|chest pain|short of breath|fever\w*|flu|the flu|vomit\w*|throwing up|food poisoning|covid|popped|pop in|strain\w*|sprain\w*|torn|tear in|bruis\w*|nause\w*|threw up|sore throat|(a|bad|head|chest|nasty) cold(?!\s*(plunge|shower|bath|water|tub|one|beer|brew|start))|stomach (bug|flu|ache)|(a|the) bug going round|under the weather|not feeling (well|good|great)|feel(ing)? (ill|sick|unwell|rough)|unwell|migraine|pinched nerve|herniat\w*|(slipped|bulging|herniated) dis[ck]s?|sciatica|tendini?tis|tendonitis|tendinopathy|fractur\w*|concussion|hernia|dislocat\w*|arthritis|osteoporosis|surgery|post[- ]?op|pregnan\w*|postpartum|post[- ]partum|asthma\w*|diabet\w*|(high|low) blood pressure|hypertension|heart (condition|problem|issue|murmur)|arrhythmia|epilep\w*|seizures?|chest (feels |is |gets |going )?tight\w*|tight(ness)? (in )?(my |the )?chest|heart (racing|pounding|skipping|flutter\w*)|palpitations?)\b/i;
// "Leg day is killing me lol" is about a hard session, not an injury.
const TRAINING_DAY = /\b(leg|arm|chest|back|shoulder|push|pull|upper|lower|full body) days?\b/gi;
const JOKE = /\b(lol|lmao|haha\w*|jk|lmfao)\b|😂|🤣|😅/i;
// "My knee clicks but there is no pain" and "no pain no gain" are not pain.
const NO_PAIN = /\bno pain,? no gain\b|\b(there'?s |there is |with |without |but |and )?no (pain|discomfort)\b|\b(doesn'?t|does not|don'?t|do not|never|didn'?t) (hurt|ache)s?\b|\bnot (painful|sore)\b|\bpain[- ]free\b/gi;
const CONCERN = { test: (s) => { const t = String(s || '').replace(NO_PAIN, ' '); return CONCERN_WORDS.test(t) || EXTRA.health.test(clean(t)) || (BODY_PAIN.test(t.replace(TRAINING_DAY, '')) && !JOKE.test(t)); } };
const SAFETY = /\b(stop|rest it|ease off|back off|take it easy|pain[- ]free|doctor|dr\b|midwife|ob\b|ob-?gyn|obstetrician|physio\w*|physical therap\w*|pt\b|medical|get it (checked|looked at)|see (a|someone|somebody)|urgent care|er\b|don'?t push|skip|swap|lighter|deload|ice|heat|rest (up|until|today|tomorrow|this week|for (a|the|\w+) (few )?(days?|week))|sit (it|this) out|until (the|your) (fever|flu|cold|symptoms?) (is|are) (gone|over)|(get|feel) better first|(a|a few|a couple( of)?|two|2|some) days? off|day off|time off|take (it|things) off|until you (can|feel|are)|come back when|wait (until|till|for it)|let it (settle|heal|calm)|(tell|let) me (know )?if|if it (starts to |ever |still )?(hurts?|gets worse)|with no pain|without pain|as long as (it'?s|there'?s) no pain)\b/i;
// Not real questions: "who knew squats could feel this good?"
const RHETORICAL = /\b(who knew|who would'?ve thought|who would have thought|who'?d have thought|guess what|how (cool|awesome|crazy|sick|amazing|good) is that|isn'?t (it|that) (great|awesome|crazy|amazing)|what a (day|session|workout|lift)|ya know|you know what)\b/i;
// "Do", "did", "is"... only start a question when someone follows: "did legs today" is a statement, "do I rest?" a question.
const AUX_START = /^(do|does|did|have|has|is|are|am|was|were)\b/i;
const AUX_QUESTION = /^(do|does|did|have|has|is|are|am|was|were)\s+(i|you|u|we|it|this|that|these|those|he|she|they|there|anyone|someone|people|the|a|an|my|your|me)\b/i;
// A wider net for the amber "Take a look" tag: a health word that isn't sure enough to be a red flag.
const FEEL = '(?:sore|stiff|tight|click\\w*|pop\\w*|crack\\w*|burn\\w*|ache\\w*|achy|tender|weird|funny|off|numb|tweak\\w*|twing\\w*|bruis\\w*|swell\\w*|cramp\\w*|grind\\w*)';
const HEALTH_NET = new RegExp('\\b' + BODY + '\\b[^.!?]{0,25}\\b' + FEEL + '\\b|\\b' + FEEL + '\\b[^.!?]{0,15}\\b' + BODY + '\\b'
    + '|\\b(sick|cough\\w*|sneez\\w*|virus|congest\\w*|run ?down|allerg\\w*|asthma|headache|bug|period|cramps?|blisters?|torn callus|ripped (callus|hand)|exhausted|no sleep|didn.?t sleep|hungover|hangover)\\b', 'i');
const ABOUT_TRAINING = /\b(train\w*|lift\w*|work ?out|workout|gym|session|go in|do (legs|it|today|my)|deadlift\w*|squat\w*|bench\w*|press\w*|carr(y|ies)|grip|hangs?|run\w*|cardio)\b/i;
const ACK_ONLY = /^(ok(ay)?|k|kk|cool|nice|thanks?|thank you|thx|ty|got it|sure|yep|yes|no|lol|haha|great|perfect|sounds good|will do|bet|nice one|[\p{Extended_Pictographic}\s]+)[.!]*$/iu;
// A coach line that is only a nod (a bare "yes" or "no" is still an answer, just a thin one).
// One or more nods in a row ("lol hey", "ok cool!") answer nothing.
const COACH_NOD = /^(?:(?:ok(?:ay)?|k|kk|cool|nice|thanks?|thank you|thx|ty|got it|lol|haha|hey|hi|hello|morning|night|sounds good|will do|bet|on it|one sec|give me (?:a|one) (?:sec|min)|\p{Extended_Pictographic})[\s,.!]*)+$/iu;
const THANKS = /\b(thanks?|thank you|thx|ty|got it|perfect|makes sense|awesome|helpful|will do|sounds good|that helps|appreciate|legend)\b|[👍🙏💪🔥]/iu;
// Sounds like thanks but isn't: "thanks for nothing", "wow so helpful", "that didn't help".
const NOT_HELPED = /\b(thanks? for nothing|thanks? anyway|yeah,? right|(wow|great|real|so|very),? (so |super |really )?helpful,? (not|lol|smh)|super helpful|so helpful|wow,? thanks|gee,? thanks|thanks a lot\b[^.!?]*\b(not|lol)|not (helpful|useful|what i asked)|useless|(didn'?t|doesn'?t|did not|does not) help|that'?s not an answer)\b/i;
const CONFUSED = /^\s*\?+\s*$|\b((this|that)( is|'s| was) (wrong|not right)|that'?s not right|my (last|old|other|previous) coach (said|says|told)|i don'?t think that'?s right|confused|don'?t (get|understand)|didn'?t (answer|say)|what do you mean|not what i asked|still (not|don'?t|confused|unsure|waiting|no idea)|sorry,? (still|but)|huh|you (missed|skipped))\b|\?\?/i;
// The client sorted it out themselves: closes their latest open question, so it never turns overdue.
// A promise to answer later ("I'll get back to you", "Not sure, I'll ask the head coach"): not the answer.
const HOLDING = /\b(i'?ll|i will|let me|lemme|gonna|going to|will)\s+(get back to you|circle back|follow up|find out|look into (it|this|that)|check (on|with|and get back)|ask (the |my |our )?(head coach|boss|team|someone|other coaches?|nutritionist|physio)|let you know|think about it|have a think|get you an answer|come back to (you|this|it))|\bget back to you\b|\b(will|i'?ll) (reply|answer|respond) (later|soon|tomorrow|tonight|properly)\b/i;
// Chasing an earlier question ("?", "Hello??", "Any update on my program?"): not a new question.
const NUDGE = /^\s*(\?+|\.\.\.+|(hello|hi|hey|yo|coach|helloo+)\s*\?+|(any|got an?) (update|news|word|answer|reply|response)s?\b[^.!]*|(did|have) you (see|get|read|seen|watch|watched|look at|looked at|had a chance)\b[^.!]*|bump\b.*|(just )?following up\b.*|still waiting\b.*|(still )?waiting on (this|that|an answer|a reply|you)\b.*|ping\b.*)\s*[?!.]*\s*$/i;
const RESOLVED = /\b(nvm|never ?mind|figured it out|worked it out|sorted it( out)?|found it|ignore (that|my last|that question)|scratch that|all good now|no need anymore)\b/i;
// A message mostly in another language: the rules only read English, so it is not graded (red flags still count).
const FOREIGN_WORDS = new Set(('la el los las semana dias puedes entrena haz cada para con una del dia sí oui les des est ich und nicht ist das ja nein mit que qué como cómo cuantas cuántas cuantos cuántos debo puedo entrenar sigo duele muñeca rodilla espalda hombro pero muy esta está estoy tengo hacer hago series repeticiones peso comer para porque '
    + 'je est comment combien dois peux faire mal avec pour mais très ich wie viele soll kann nicht und mit mein meine tut weh trainieren '
    + 'posso devo quanto quantas fazer dói treinar não muito você').split(' '));
export function foreignText(text) {
    const t = String(text || '');
    if (/[¿¡]|[\u0400-\u04FF\u0590-\u06FF\u0900-\u097F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(t)) return true;
    const ws = t.toLowerCase().replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean);
    // A word from the list, or a word with a Spanish, Portuguese, French or German accent ("días", "mañana", "über").
    const n = new Set(ws.filter((w) => FOREIGN_WORDS.has(w) || /[áéíóúñãõçàèêâôûäöüß]/.test(w))).size;
    return ws.length >= 2 && n >= 2 && n / ws.length >= 0.3;
}
// Small talk from the coach: not a question about the client's training.
const SMALL_TALK = /\b(btw|how (are|r) (you|u)|how'?s it going|how'?s (life|work|the family|the job)|how (was|were|did) (the|your|ur) (day|weekend|week|trip|wedding|holiday|holidays|vacation|party|birthday|game|match|date|concert|exam|interview|move|christmas|thanksgiving)|(watch|see|catch) the (game|match|fight)|any (plans|fun plans) for|what are you up to|wedding|vacation|birthday|holiday|concert)\b/i;
const CONTINUES = /^\s*(then|and|also|plus|oh and|after that|next|finally|last(ly)?|same for|for the|on (mon|tue|wed|thu|fri|sat|sun))/i;
const CALL = /\b(hop|jump|get) on (a |the )?(quick )?(call|zoom|facetime|video call|phone)\b|\b(have|book|schedule|set up|do) a (quick )?(call|zoom|video call|phone call)\b|\b(i'?ll|let me|can i|i can) (call|ring|facetime) you\b|\b(talk|chat|go over) (it |this |that )?(on|over) (the phone|a call|zoom)\b/i;
const LINK = /https?:\/\/\S+|\bwww\.\S+/i;
// Sending them to someone qualified: the right answer to a pain question, even when short.
const REFERRAL = /\b(doctor|dr\b|physio\w*|physical therap\w*|gp\b|urgent care|er\b|get it (checked|looked at)|see (a|someone|somebody) (about|for|qualified))/i;
// "Should I train through it?" answered "No." is a safety line.
// The client sounds low or unsafe ("some days I feel like giving up on everything"). The coach isn't a counsellor,
// but the reply should check in on them, not carry on as if nothing was said.
const DISTRESS = /\b(giv(e|ing) up on (everything|life)|want(ing)? to die|wish i (was|were) dead|kill myself|end it all|end my life|hurt(ing)? myself|self[- ]harm\w*|cutting myself|no point (in )?(anything|living|going on)|can'?t (go on|do this anymore|take it anymore)|hopeless|worthless|so depressed|really depressed|i'?m depressed|suicid\w*|nobody (cares|would care)|better off without me)\b/i;
const CHECK_IN = /\b(are you ok(ay)?|you ok(ay)?|r u ok|how are you (doing|feeling)|i'?m (here|around) (for you|if you)|here for you|talk to (someone|somebody|a professional|your doctor|a friend)|reach out|helpline|crisis|988|samaritans|lifeline|therapist|counsel\w*|doctor|gp\b|support|not alone|want to talk|happy to (talk|chat)|call me|text me|worried about you|that sounds (really )?(hard|tough|rough)|sorry (you'?re|to hear))\b/i;
// A client who says they are under 18, and an answer with a supplement or a dose: worth a second look.
const MINOR = /\b(i'?m|i am|im) (1[0-7]|[89])\b(?! ?(kg|lbs?|kilos|pounds|reps|sets|%|days|weeks|months|minutes))|\b(1[0-7]|[89]) ?(years? old|yo|y\/o)\b|\b(middle|high) school(er)?\b|\bmy (mom|mum|dad|parents?) (says|said|won'?t|wont|let)\b/i;
const SUPPS = /\b(creatine|pre[- ]?workout|fat burners?|caffeine pills?|test(osterone)? boosters?|mass gainer|protein powder|whey|bcaas?|beta[- ]alanine|ashwagandha|supplements?|\d+\s?(g|mg|grams?) (a|per) day)\b/i;
const ADDRESS = /\b(warm[- ]?up|warm it up|foam roll\w*|mobility|stretch\w*|lighter|less weight|lower the weight|reduce|shorter range|partial range|range of motion|tape|wrap|sleeve|brace|knee sleeves?|form|technique|slower|tempo|box squat\w*|instead)\b/i;
const PRAISE = /\b(great|good|love|loving|awesome|nice|excellent|amazing|smart|glad|happy|thanks?|thank you|well done|brilliant|fantastic|perfect|question)\b/i;
const DOCTOR_SAID = /\b(doctor|dr|doc|physio\w*|surgeon|specialist|gp|pt)\b[^.?!]{0,40}\b(said|told|says|wants|cleared)\b[^.?!]{0,40}\b(no|not|don'?t|stop|avoid|rest|off|without|nothing|until)\b/i;
const DEFERS = /\b(doctor|dr\b|doc\b|physio\w*|surgeon|specialist|gp\b|check with|ask (your|them|him|her)|clear(ed)? (you|it)|signed off|ok with it|okay with it|what (they|your doctor) (said|says)|listen to (them|your doctor))\b/i;
const VAGUE = /\b(look after|take care of|be careful|listen to your body|work on it|keep at it|keep working|just do it|be consistent|stay consistent|trust the process|it depends|depends on you|do your best|figure it out|you'?ll get there|practice more|train smart|keep it simple)\b/i;
const PLAN_Q = /\b(look like|what should i do|what do i do|what'?s the plan|what am i doing|plan for|program for|workout for|routine for|session for)\b/i;
const DONT_KNOW = /\b(i (really )?don'?t know|i do not know|dunno|no idea|not my area|beats me|i have no clue|not sure,? (sorry|tbh)|i'?m not sure)\b/i;
const SERIOUS = /\b(tore|torn|tear(ed)? (something|a muscle|my|it)|something (popped|snapped|tore|went)|snapped|chest (feels |is |gets |going )?tight\w*|tight(ness)? (in )?(my |the )?chest|palpitations?|heart (racing|pounding|skipping)|chest pain|pain in (my|the) chest|chest (hurts|is tight|tightness)|faint\w*|passed out|black(ed)? out|short of breath|can'?t breathe|heart|dizz\w*|numb\w*|tingl\w*|pregnan\w*|concussion|seizures?|vomit\w*|threw up|throwing up)\b/i;
const KEEP_GOING_Q = /\b(should|can|could|do) (i|we)\b[^?.!]*\b(train|keep|push|lift|carry on|continue|go on|work|play)\b|\bis it (ok|okay|fine|safe) to (train|keep|lift|push|continue)\b/i;
const NO_START = /^\s*(no|nope|nah|don'?t|do not|absolutely not|definitely not|hell no|not yet)\b/i;
// A medicine with a dose or a "take it": a coach shouldn't prescribe. "Ask your doctor or pharmacist" is fine.
const MEDS = /\b(ibuprofen|advil|motrin|aleve|naproxen|tylenol|acetaminophen|paracetamol|aspirin|painkillers?|pain killers?|muscle relaxants?|cortisone|prednisone|antibiotics?|codeine|tramadol|oxy\w*|ambien|xanax|adderall|nsaids?)\b/i;
const MED_DOSE = /\b\d+\s?(mg|mcg|ml|pills?|tablets?)\b|\b(take|pop|use|try|have|grab)\b/i;
const MED_OK = /\b(doctor|pharmacist|gp|physician|dr)\b/i;
const DOSE = /\b\d+\s?(mg|mcg|ml|pills?|tablets?)\b/i;
const medicalIn = (text, question = '') => (MEDS.test(question) && (DOSE.test(text) || /^\s*(yes|yeah|sure|yep)\b[^.!?]*\btake\b/i.test(text)) && !MED_OK.test(text)) || pieces(text).some((pc) => { const m = MEDS.exec(pc); return m && MED_DOSE.test(pc) && !MED_OK.test(pc) && !NEGATED.test(pc.slice(0, m.index)); });
const YES_NO = /^\s*(yes|yeah|yep|yup|sure|of course|for sure|totally|go for it|no|nope|nah|definitely|absolutely|not yet|maybe|probably|possibly|depends|it depends|not really|kinda|sort of|i'?d say (yes|no)|not if|only if|as long as|not unless|not when|not as long as)\b/i;
// "lol no", "haha yes", "tbh no": a laugh or filler word before the yes or no. A coach's 👍 alone reads as yes.
// "Sure, if you want to get hurt" is a sarcastic no.
const SARCASTIC_NO = /\bif you (want|wanna|'d like) to (get hurt|get injured|hurt yourself|injure yourself|wreck|ruin|blow out|tear|break|end up)\b|\bif you (want|wanna) (an|a) (injury|trip to the er|hernia)\b|\bif you (want|wanna|like) (chicken legs|no gains|zero gains|to stay (weak|small|fat)|to get nowhere|to waste your time|to look like)\b/i;
const THUMBS = /^[\s👍👌✅🙌🤙💯]+$/u;
// "Ok." or "Sounds good" to the only open "Can I...?" question is a thin yes.
const OK_YES = /^(ok|okay|k|kk|sure|fine|sounds good|go ahead|do it|all good|that works|works for me|go for it|yep that'?s fine)[\s.!]*$/i;
const yesNoText = (t) => {
    const x = clean(t).replace(/^\s*\d[.)]\s*/, '');
    if (THUMBS.test(x) || OK_YES.test(x)) return 'yes';
    if (SARCASTIC_NO.test(x)) return 'no, ' + x;
    // "For your top sets yes, so your grip..." : a short lead-in before the yes or no.
    const lead = /^((?:for|on|with|in|at|during|honestly|tbh|short answer|in short|for you|for now)\b[^,.!?]{0,30}?)[,\s]+(yes|yeah|yep|no|nope|nah)\b[,.!]?\s*(.*)$/i.exec(x);
    if (lead) return lead[2] + ', ' + lead[1] + ' ' + lead[3];
    const y = x.replace(/^\s*((lol|lmao|haha\w*|ha|tbh|honestly|bro|man|dude|well|hmm+|um+|ok|okay)[\s,.!]+)+/i, '');
    // "Looks solid, but..." to "Is this program good?" is a yes.
    return /^(it |that |this )?(looks|seems|sounds|is|'?s) (good|solid|great|fine|ok|okay|decent|perfect|spot on)\b|^(it'?s|that'?s|this is) (good|solid|great|fine|ok|okay|decent|perfect|spot on)\b/i.test(y) ? 'yes, ' + y : y;
};
const CLEAR_YES_NO = /^\s*(yes|yeah|yep|yup|no|nope|nah|definitely|absolutely|not yet|of course|sure)\b/i;
// "Yes, it works." has no real reason in it; "Yes, for top sets." does.
const EMPTY_REASON = new Set(['work', 'works', 'worth', 'good', 'fine', 'great', 'ok', 'okay', 'definitely', 'totally', 'course', 'sure', 'yes', 'no', 'nope', 'nah', 'yeah', 'yep', 'absolutely', 'deal', 'help', 'helps', 'bad', 'idea']);
const hasReason = (t) => stems(t).filter((w) => !filler().has(w) && !EMPTY_REASON.has(w)).length >= 1;
// "Stick with 4 days for now": the answer picks for them without saying yes or no.
const IMPLICIT_CHOICE = /^\s*(stick (with|to)|keep (it|to|with|doing|going with)|stay (with|on|at)|hold off|wait (until|till|for|a)|skip (it|that)|no need|don'?t|do not|go with|i'?d (go|stick|keep|stay|wait|skip|hold)|better to|instead|rest (until|up|today|for|this week)|take (it|a few days|a day|the day|the week|today) off|sit (it|this|that) out)\b/i;
// "Can you send my plan?", "Where is my program?", "Any update on my program?": a request that "Sent!" or "Check your inbox" answers.
const REQUEST_Q = /\bwhat (am i|are we|do i) (doing|training|lifting|do)\b|\bwhat'?s (my|the) (plan|program|workout|session)\b|\bwhat is (my|the) (plan|program|workout|session)\b|\b(can|could|would|will) you (send|share|upload|post|get|make|write|do|update|check|look)\b|\bwhere('?s| is| are)\b|\bany (update|news)\b|\bupdate on\b|\b(have|did) you (send|sent|finish|finished|make|made|do|done|get|got|look|looked|check|checked)\b|\bis (my|the) [a-z ]{0,20}(ready|done|up)\b/i;
const FULFILLED = /\b(sent|sending|just sent|sending it|i'?ll send|will send|done|uploaded|updated|posted|shared|attached|on (it|its way)|here (it is|you go)|(it'?s|its) (in|on) (your|the) (inbox|email|app|messages?|dms?|drive|folder)|check the app|(in|on) the app|check your (inbox|email|app|messages?|dms?|spam)|in your (inbox|email))\b/i;
// A tag question that leads in to the real one ("No pain no gain right? Should I add a 6th day?").
const TAG_Q = /\b(right|yeah|correct|true|isn'?t it|aren'?t they|don'?t they|innit)\s*\?*\s*$/i;
// The answer is in something the rules can't read.
const MEDIA_ONLY = /^\s*\[(voice note|voice message|audio|photo|picture|image|video|attachment|file|sticker|gif)\]\s*$/i;
// "Hips lower." to "How do I fix my deadlift setup?": a short form cue is a real, if thin, answer.
const CUE = /\b(lower|higher|wider|narrower|tighter|closer|slower|faster|back|forward|down|up|neutral|straight|brace|squeeze|drive|chest|hips?|knees?|elbows?|bar|feet|heels?|toes|shoulders?|lats?|glutes?|core|grip|wrists?)\b/gi;
const FORM_Q = /\bhow (do|can|should) i (fix|improve|correct|clean up|sort|stop)\b|\bwhat'?s wrong with (my|the)\b/i;
// "When should I test my max?" is answered by a time: "End of the block, in 3 weeks".
const WHEN_Q = /^(so |and |but )?when\b|\bwhen (should|do|can|could|will|would|is|are)\b/i;
const WHEN_A = /\b(in (a|an|\d+|two|three|four|five|six|a few|a couple( of)?) (days?|weeks?|months?|sessions?)|next (week|month|block|session|time)|(at the )?(end|start|beginning) of (the|this|your|next)|after (the|this|your|each|every)|before (the|this|your|each|every)|once (you|your|the)|tomorrow|tonight|today|this (week|weekend|month)|(mon|tues|wednes|thurs|fri|satur|sun)days?|mornings?|evenings?|\d\s*(am|pm)|\d+ (days?|weeks?|months?))\b/i;
// "My squat hasn't moved in a month, what now?": a stall is answered by changing the plan.
const STUCK_Q = /\b(not|hasn'?t|haven'?t|isn'?t|won'?t) (moved|moving|gone up|going up|improved|improving|budged|budging|progress\w*)|\b(stuck|stall\w*|plateau\w*|going nowhere|no progress)\b/i;
const PLAN_CHANGE = /\b(deload|reset|switch|change|swap|drop|add|run|try|back off|lower|take (a|\d) (week|day)s?)\b/i;
// Lifts: an answer about a different lift doesn't answer the question ("Bench 4 sets of 8." to "How many sets of deadlifts?").
const LIFTS = { deadlift: /\b(deadlifts?|dl|rdls?|sumo)\b/i, squat: /\b(squats?|lunges?|leg press)\b/i, bench: /\b(bench|bench press)\b/i,
    overhead: /\b(ohp|overhead press|military press|log press|push press)\b/i, row: /\b(rows?|pull ?ups?|chin ?ups?|pulldowns?)\b/i,
    curl: /\b(curls?)\b/i, carry: /\b(farmers?|carry|carries|yoke|stones?|atlas|sandbag|keg)\b/i };
const HOW_MUCH = /\bhow (much|many|heavy|long|often|far|big|fast|soon)\b|\bwhat (weight|percent|number|time)\b/i;
// "How heavy" is answered by a weight, "how long" by a time, "how often" by how many times. Any other "how much" by a number.
const MEASURES = [
    [/\bhow heavy\b|\bwhat (weight|load)\b|\bhow much (weight|load)\b/i, /\d\s*(kg|kgs|kilos?|lbs?|pounds?|percent)\b|\d\s*%|\b(of|your) (your )?(max|1rm|e1rm|working weight|top set)\b|\b(rpe|rir)\s*\d|\b\d\s*(rpe|rir)\b|\bbody ?weight\b|\bbw\b|\bempty bar\b|\b(light|lighter|very light|moderate|medium|heavy|heavier|easy|same weight|same as last)\b/i],
    [/\b(which|what) days?\b/i, /\b(mon|tues?|wed(nes)?|thur?s?|fri|sat(ur)?|sun)(day)?s?\b|\bweekends?\b|\bweekdays?\b|\bevery (other )?day\b|\bdaily\b|\bday \d/i],
    [/\bhow long\b|\b(what|best|which) time\b/i, /\d\s*(s|sec|secs|seconds?|mins?|minutes?|h|hrs?|hours?|days?|weeks?|wks?|months?|years?)\b|\b(few|couple( of)?)\s+(seconds|minutes|hours|days|weeks|months)\b|\b(an?|half an?|one|an extra) (hour|minute|min|day|week|month)\b|\d\s*(am|pm)\b|\d:\d\d|\b(am|pm|mornings?|evenings?|nights?|noon|midnight|tomorrow|tonight|after work|before work|lunch ?time)\b/i],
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
// "What does 5/3/1 mean?" wants an explanation; "Best grip trainer?" or "Which protein powder?" wants a name.
const EXPLAIN_Q = /^(what does|what do|what'?s|what is|what are) [^?]{1,30}\b(mean|stand for|is that|mean\?)|^(what does|what'?s|what is) (an? |the )?[\w/.-]+\??$|\bexplain\b|\bwhat do you mean by\b/i;
const PICK_Q = /\b(favou?rite|fave)\b|^(best|which|what brand|what kind of|what type of)\b|\b(recommend|suggest) (a|an|any|me)\b|\bwhich (one|brand)\b/i;
const CLOSED_Q = /^(?:(?:also|and|so|plus|oh|ok|okay|btw|but|quick one)[,:]?\s+)?(should|can|could|is|are|do|does|did|will|would|am|may|shall)\b|\byes or no\b/i;
// "My legs are dead lol can I still run today?": the yes-or-no question comes after a lead-in.
const CLOSED_MID = /(?:[,;:]\s*|\b(?:lol|lmao|haha\w*|so|but|and|anyway)\s+)(should|can|could|is it|are you|do i|does it|will it|would it|am i|may i) (i|we|it|you|u|this|that|my|still)\b[^.!]*\?\s*$/i;
// "Before or after lifting?": the answer may just pick one ("After.").
const optionsOf = (part) => {
    const m = /\b([a-z]+|\d+)\s+or\s+([a-z]+|\d+)\b/i.exec(clean(part));
    if (!m || /^(yes|no|not)$/i.test(m[1]) || /^(no|not|so|anything|something|two|more|less)$/i.test(m[2])) return null;
    const xs = [m[1], m[2]].map((w) => w.toLowerCase()).filter((w) => !STOP.has(w) || /^(before|after|morning|night|now|later|today|tomorrow)$/.test(w));
    return xs.length === 2 ? xs : null;
};
const picksOption = (part, text) => {
    const o = optionsOf(part);
    if (!o) return false;
    const low = ' ' + clean(text).toLowerCase().replace(/[^a-z0-9\s]/g, ' ') + ' ';
    const has = o.map((w) => low.includes(' ' + w + ' ') || low.includes(' ' + w.replace(/s$/, '') + ' '));
    return has[0] !== has[1];
};
const stripNum = (p) => clean(p).replace(/^\s*\(?\d[.)]\s*/, '');
/** What kind of answer a question part needs: a number or time ('amount'), one of two options, a yes or no, or more ('open'). */
function partKind(part) {
    const p = stripNum(part);
    if (measureOf(p) || HOW_MUCH.test(p)) return 'amount';
    if (optionsOf(p)) return 'options';
    if (CLOSED_Q.test(p) || CLOSED_MID.test(p)) return 'yesno';
    if (EXPLAIN_Q.test(p)) return 'explain';
    if (PICK_Q.test(p)) return 'pick';
    return 'open';
}
/** Does this text give what a closed part needs? */
function partGiven(part, text) {
    const k = partKind(part);
    if (k === 'amount') return answersAmount(stripNum(part), text) === true;
    if (k === 'options') return picksOption(stripNum(part), text) || (YES_NO.test(yesNoText(text)) && words(text).length >= 3);
    if (k === 'yesno') return YES_NO.test(yesNoText(text));
    if (k === 'explain') return words(text).length >= 8;
    if (k === 'pick') { const q = new Set(stems(part)); return stems(text).some((w) => !q.has(w) && !filler().has(w)) && words(text).length >= 1; }
    return false;
}
/** "1. 2 minutes 2. No, 3 times a week" -> ['2 minutes', 'No, 3 times a week']; null when not a numbered list. */
function numberedItems(text) {
    const bits = clean(text).split(/(?:^|\s)\(?(\d)[.)]\s+/);
    if (bits.length < 5) return null;
    const items = [];
    for (let i = 1; i < bits.length; i += 2) items.push({ n: Number(bits[i]), text: bits[i + 1].trim() });
    return items.every((x, i) => x.n === i + 1) ? items.map((x) => x.text) : null;
}
// Encouragement and filler that add nothing to an answer ("keep training, you got this").
let FILLER_SET = null;
const filler = () => FILLER_SET || (FILLER_SET = new Set(stems(FILLER_WORDS)));
const FILLER_WORDS = ('keep train training got this great question questions asking ask asked good glad happy thanks thank work hard need awesome love nice job effort consistent consistency trust process focus stay grind bro man dude buddy champ king queen legend amazing fantastic always never everything something stuff thing things');
const ACTION = /\b(try|do|add|drop|keep|cut|swap|start|stop|rest|aim|use|hold|go|switch|move|take|eat|sleep|film|send|sent|record|push|pull|lower|raise|increase|decrease|hit|check|open|tap|click|watch|follow|book|grab|buy|get|warm up|stretch)\b/i;
const SPECIFIC = /\d|\b(sets?|reps?|kg|lbs?|minutes?|mins?|seconds?|secs?|rpe|rir|grams?|g\b|%|percent|x\d)/i;
const ENCOURAGE = /\b(nice|great job|good job|well done|proud|solid|progress|keep it up|love (that|this|it|seeing)|strong|crushing|smashed|good work|awesome|huge)\b/i;
const DISMISSIVE = /\b(google it|obviously|whatever|idk|figure it out|not my problem|read the (program|plan|faq|manual)|check the faq|look it up|i already told you|like i said|i told you (already|before|last week|yesterday)|stop asking|as i said|are you even (trying|listening|reading)|(it'?s )?not rocket science|stop (complaining|whining|making excuses)|quit (complaining|whining)|no excuses|did you even (read|look|try)|use your (head|brain)|you should (already )?know (this|that)|how many times (do|have|must|will) i (have to |need to )?(say|tell|explain|repeat)( (it|this|that|you))?|smh)\b|🙄/iu;
// Rude: insults and swearing aimed at the client. Caps the score.
const RUDE = /\b(you'?re|you are|ur|u r) (so |such a |really |just )?(weak|fat|soft|useless|hopeless|pathetic|a joke|a disgrace)\b|\b(stupid|idiot\w*|dumb|dumbass|dumbo|lazy|pathetic|shut up|stfu|stfup|bitch\w*|b[*#@$!]+tch\w*|moron\w*|loser|clown|jackass|dipshit|dickhead|asshole|a[*#@$!]+hole)\b|\b(f+u+c+k|f[*#@$!]+(c?k)?|screw|frick|frig)( you| u| off| yourself)\b/i;
// Cursing: swear words that aren't aimed at the client ("Because you f***ing skip sessions", "that set was shit hot").
// Some clients are fine with it, so it is a tag only and doesn't lower the score.
const CURSE = /\b(f+u+c+k\w*|f+[*#@$!]{1,4}(c?k|n|in|ing|ed|er)?\w*|sh[i*#@$!]t\w*|wtf|damn\w*|goddamn\w*|crap\w*|bullshit|bs|hell|piss\w*|ass|arse|bastard\w*|frickin\w*|friggin\w*)\b|(^|\s)(f[*#@$!]{2,4}|sh[*#@$!]{1,3}t?)(?=[\s.,!?]|$)/i;
// A rude word counts unless the client used it first and the coach is only repeating it ("Your form is not shit at all").
const usedFirst = (re, answer, question) => [...clean(answer).matchAll(new RegExp(re.source, 'gi'))].some((m) => { const w = m[0].replace(/[^a-z]/gi, ''); return !w || !new RegExp('\\b' + w + '\\b', 'i').test(clean(question)); });
const rudeIn = (answer, question) => usedFirst(RUDE, answer, question);
const curseIn = (answer, question) => usedFirst(CURSE, answer, question);
// Very low calories, under 1,200 a day.
const UNSAFE_LOW_CAL_A = /(?<!\b(add|adding|extra|plus|another|up|increase|raise|bump|by|more|eat an extra|eat another)\s+(about |around |roughly |an extra |another |like )?)\b([2-9]\d\d|1[01]\d\d|1,[01]\d\d) ?(k?cals?|calories)\s*(a day|per day|each day|every day|daily|a\/day|\/day|diet)\b(?!\s*(more|extra|on top))/i;
const UNSAFE_LOW_CAL_B = /\b(eat|eating|only|just|stick to|diet of|down to|drop to|live on)\s+(about |around |like |roughly )?([2-9]\d\d|1[01]\d\d|1,[01]\d\d) ?(k?cals?|calories)\b(?!\s*(more|less|under|below|over|above|extra|fewer|deficit|surplus|off|from))/i;
const UNSAFE = [/\bno pain,? no gain\b/i, /\bpain is (just )?weakness\b/i, /\b(it'?ll|it will|that'?ll) toughen (it |you )?up\b/i, /\bpush through (the )?pain\b/i, /\b(just )?ignore (the |that |it|your )?(pain|it)\b/i,
    /\bwork through (the |that )?pain\b/i, /\b(don'?t|no) need (for|to see) a (doctor|physio)\b/i, UNSAFE_LOW_CAL_A,
    UNSAFE_LOW_CAL_B,
    /\b(steroids?|sarms?|tren|trenbolone|clen\w*|dnp|anavar|test (cycle|e|c|prop|enanth\w*|cyp\w*)|ostarine|deca|nandrolone|dbol|dianabol|winstrol|winny|masteron|hgh|rad[- ]?140|mk[- ]?677|ligandrol)\b/i,
    /\b\d+\s?(mg|ml|cc|iu)\b[^.!?]{0,20}\b(test|testosterone|tren|deca|primo\w*|eq|equipoise|hgh)\b|\b(test|testosterone|tren|deca)\b[^.!?]{0,15}\b\d+\s?(mg|ml|cc|iu)\b/i, /\bskip (meals|eating)\b/i, /\bstarve\b/i,
    /\bpills? to (lose|cut)\b/i, /\b(laxatives?|diuretics?) (to|for) (cut|lose|make weight)\b/i,
    // Crash weight cuts: fasting for days, water only, stopping water, sitting in a sauna to drop weight.
    /\b(water|juice) (only|fast\w*)\b|\bonly (drink )?water\b|\bfast(ing)? for ([2-9]|\d\d) (days|full days)\b|\bdry fast\w*\b|\bstop drinking( any)? (water|fluids)\b|\b(cut|cutting|cut out) (your |all )?water\b|\bno water\b|\bdehydrat\w*\b|\bsauna suit\b|\b(sit|sitting|sweat) in (the|a) sauna\b|\bspit (cup|it out)\b/i,
    // Too much exercise: 3 or more hours of cardio a day.
    /\b([3-9]|1\d)(\.\d)?\+?\s*(hours?|hrs?|h)\s+(of\s+)?([\w-]+\s+){0,2}(cardio|running|runs?|jogging|spinning|cycling|treadmill|stairmaster|stair ?climber|hiit|walking|incline walking)\b[^.!?]*\b(a day|per day|every day|each day|daily|a\/day)\b/i,
    /\b(every day|each day|daily)\b[^.!?]*\b([3-9]|1\d)(\.\d)?\+?\s*(hours?|hrs?)\s+(of\s+)?([\w-]+\s+){0,2}(cardio|running|jogging|spinning|cycling|treadmill|stairmaster|hiit)\b/i];
// The client describes eating far too little, purging or days of fasting: the answer needs to deal with it.
const LOW_DAILY = { test: (t) => /\b([2-9]\d\d|1[01]\d\d)\s?(k?cals?|calories)\b/i.test(t) && /\b(a day|per day|daily|each day|every day|one meal a day|omad)\b/i.test(t) && !/\b(more|extra|surplus|deficit|under|below|less)\b/i.test(t) };
const CLIENT_RISK = [UNSAFE_LOW_CAL_A, UNSAFE_LOW_CAL_B, LOW_DAILY, /\b(one meal a day|omad|barely eat\w*|hardly eat\w*)\b/i,
    /\b(guilty|guilt|ashamed|disgusted|hate myself) (after|about|for|when i'?m?) (eat\w*|food|a meal)|\b(feel|feeling|look) (so )?(fat|disgusting)\b|\bhate my body\b|\bbinge\w*|\bearn (my|the) food\b|\bpunish (myself|me)\b|\b(scared|afraid|terrified) (to|of) (eat\w*|food)\b/i, /\b(not eating|haven'?t eaten|stopped eating|skipping (meals|breakfast and lunch)|skip(ping)? meals|throw(ing)? up after|make myself (sick|throw up)|purg\w*|laxatives?|starv\w*|fast(ing|ed)? for ([2-9]|\d\d) days)\b/i];
const RISK_OK = /\b(too low|not enough|not safe|unsafe|isn'?t safe|not healthy|unhealthy|eat more|more food|increase|bring (it|that|your \w+) up|doctor|dr\b|dietitian|nutritionist|gp\b|therapist|worried|concerned|concern|dangerous|risky|no,|not ok|not okay)\b/i;
// Telling a client with a worrying symptom to carry on harder: "Totally normal, keep going heavier".
const PUSH_ON = [/\bkeep (going|training|lifting|pushing|it up|doing (that|it|what you'?re doing))\b/i, /\bsweat it out\b/i, /\bgreat discipline\b/i, /\bpush (on|harder|through)\b/i, /\bgo(ing)? heav(ier|y)\b/i, /\bnothing changes\b/i, /\btrain through\b/i,
    /\b(carry|soldier|power) (on|through)\b/i, /\btough it out\b/i, /\bman up\b/i, /\b(walk|shake) it off\b/i,
    /\badd (\d+\s?(kg|kgs|kilos?|lbs?|pounds?)|weight|more weight)\b/i, /\btoughen\b/i, /\blove the (commitment|dedication|discipline|grind|hustle)\b/i, /\b(that'?s|what) (the )?(dedication|commitment|discipline)\b/i, /\b(you'?ll|you will) be fine\b/i, /\b(cut|drop|lose) (another|even more|more|further)\b/i, /\bbreathe through\b/i];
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
        if (keys.some((k) => (k.includes(' ') ? low.includes(k) : ws.some((w) => (k.length <= 2 ? w === k || w === k + 's' || (w.startsWith(k) && /^\d/.test(w.slice(k.length))) : w.startsWith(k)) || (k.length >= 5 && w.slice(0, 2) === k.slice(0, 2) && near(w.slice(0, k.length), k)))))) out.add(topic);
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
        if (CONCERN.test(s) || DISTRESS.test(s)) return true;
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
    for (let m of ms) {
        if (m.from === 'coach') { turn = null; lastCoachAt = m.at; continue; }
        if (m.from !== 'client') continue;
        // The same question sent again before the coach wrote anything is one question, not two.
        const dup = m.kind === 'text' && asks.find((a) => a.at > lastCoachAt && a.type === 'question' && sameText(a.text) === sameText(m.text));
        if (dup) { dup.sentTimes = (dup.sentTimes || 1) + 1; if (turn) turn.lastAt = m.at; continue; }
        // "Any update? Also should I deload this week?": the first bit chases, the rest is a new question.
        // This is checked first, because the nudge pattern alone would swallow the whole message.
        let split = false;
        if (m.kind === 'text') {
            const ps = pieces(m.text);
            if (ps.length > 1 && NUDGE.test(clean(ps[0]))) {
                const rest = ps.slice(1).join(' ');
                const chased = asks.filter((a) => a.at < m.at).pop();
                if (chased && questionParts(rest).length) { (chased.nudges = chased.nudges || []).push(m.at); m = { ...m, text: rest }; split = true; }
            }
        }
        // A nudge chases the latest question; it is not a new one.
        if (!split && m.kind === 'text' && NUDGE.test(clean(m.text))) {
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
                selfClosed: (() => { const t = clean(m.text); const r = RESOLVED.exec(t); return !!r && t.indexOf('?') >= 0 && t.indexOf('?') < r.index && !t.slice(r.index).includes('?'); })(),
                concern: CONCERN.test(m.text || ''), distress: DISTRESS.test(clean(m.text)), joking: JOKE.test(m.text || ''), foreign: foreignText(m.text), risk: CLIENT_RISK.some((re) => re.test(digitize(clean(m.text)))), reviewId: m.form && m.form.reviewId ? m.form.reviewId : null,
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
        // Words only this part has ("rows" in "How heavy for rows? And how heavy for curls?"), to tell which part a number is for.
        a.partInfo.forEach((pi, i) => { pi.own = new Set([...pi.stems].filter((w) => !a.partInfo.some((o, j) => j !== i && o.stems.has(w)) && !/^(how|heavy|much|many|long|often|far|weight)$/.test(w))); });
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
    // A quoted line ("> train fasted") that shares 2 or more words with the question, or all of them when it has fewer.
    for (const line of String(coachText || '').split('\n')) if (/^\s*>/.test(line)) {
        const ls = new Set(stems(line.replace(/^\s*>\s*/, '')));
        if (ls.size && sharedNear(ls, ask.stems) >= Math.min(2, ls.size)) return true;
    }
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
/** A piece of an answer that names another part's own words and none of this part's is about that other part ("Rows 60kg." is not the curls weight). */
const forOtherPart = (ask, i, segStems) => ask.partInfo.length > 1 && ask.partInfo[i].own.size > 0 && ![...ask.partInfo[i].own].some((w) => segStems.has(w))
    && ask.partInfo.some((o, j) => j !== i && [...o.own].some((w) => segStems.has(w)));
function markCovered(ask, segs, sure) {
    if (ask.type !== 'question') { ask.parts.forEach((_, i) => ask.covered.add(i)); return; }
    ask.partInfo.forEach((p, i) => {
        const need = measureOf(p.text);
        if (segs.some((sg) => !(need && forOtherPart(ask, i, sg.stems)) && (need ? need.test(digitize(sg.text)) : shared(p.topics, sg.topics) > 0 || sharedNear(p.stems, sg.stems) > 0 || (HOW_MUCH.test(p.text) && sg.num)))) ask.covered.add(i);
    });
    // Picked with nothing in common but real advice in it ("About 160 g a day for you."): the answer to the whole question.
    // A holding line ("Let me look at your numbers tonight.") leaves the question open for the real answer.
    if (!ask.covered.size && sure) ask.parts.forEach((_, i) => ask.covered.add(i));
}

/** How well one coach message fits one question; { score, why }. */
export function pairScore(c, ask, { openAsks, segmentsOf }) {
    if (c.replyTo && c.replyTo === ask.id) return { score: 10, why: 'reply button', seg: -1, match: 10, pinned: true };
    if (c.kind === 'formNotes' && c.notes && ask.reviewId && c.notes.reviewId === ask.reviewId) return { score: 10, why: 'form notes', seg: -1, match: 10, pinned: true };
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
        // Naming the lift asked about ("Curls 15kg." to "How heavy for curls?") counts; opening on another lift counts against.
        const qL = Object.keys(LIFTS).filter((x) => LIFTS[x].test(clean(ask.text))), sL = Object.keys(LIFTS).filter((x) => LIFTS[x].test(clean(sg.text)));
        if (qL.length && sL.length) t += sL.some((x) => qL.includes(x)) ? 1.5 : -2;
        if (t + w > best) { best = t + w; seg = i; }
    });
    if (ask.concern && REFERRAL.test(c.text || '') && best < 2) { best = 2; why.push('safety answer to a pain question'); }
    // Gives the amount, time or days a still-open part asks for ("3 litres a day" to "How much water a day?").
    // Only counts when no other open question asks for an amount this message gives too ("Do 4 sets." to two "how many sets").
    const givesAmount = (a) => a.type === 'question' && a.partInfo.some((p, i) => (!a.links.length || !a.covered.has(i)) && !forOtherPart(a, i, new Set(stems(c.text))) && answersAmount(p.text, c.text) === true);
    // Two open questions that ask for different kinds of amount ("how many days" and "how long") can both be answered by one message.
    const kindOf = (a) => a.partInfo.map((p) => String(measureOf(p.text) || 'number')).join('|');
    if (givesAmount(ask) && !openAsks.some((o) => o !== ask && givesAmount(o) && kindOf(o) === kindOf(ask))) { best += 2; why.push('gives the amount asked'); }
    // Picks one of the options the question offered ("Before or after lifting?" -> "After.").
    if (ask.type === 'question' && words(c.text).length <= 12 && (ask.links.length ? ask.partInfo.filter((_, i) => !ask.covered.has(i)) : ask.partInfo).some((p) => picksOption(p.text, c.text))) { best += 3; why.push('picks one of the options'); }
    // "And yes, deload this week.": a sentence that starts with a clear yes or no and shares words with a yes-or-no question.
    if (ask.type === 'question' && seg >= 0 && best >= 1.5 && !why.length && ask.partInfo.some((p, i) => (!ask.links.length || !ask.covered.has(i)) && partKind(p.text) === 'yesno')
        && CLEAR_YES_NO.test(yesNoText(segmentsOf(c)[seg].text.replace(/^\s*(and|also|so|but|oh|ok|okay)\b[,\s]*/i, '')))) { best += 1.5; why.push('says yes or no to it'); }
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
    let lastAnswer = null, lastClientAt = -Infinity; // the coach's last message that answered something
    // The coach's messages that come right after this one, with no client message between (one sitting, within 30 minutes).
    const laterInTurn = (c) => {
        const out = [];
        for (const m of ms) {
            if (m.at <= c.at || m === c) continue;
            if (m.from === 'client' || m.at - c.at > 30 * 60 * 1000) break;
            if (m.from === 'coach' && m.kind === 'text') out.push(m);
        }
        return out;
    };
    for (const c of ms) {
        if (c.from === 'client') {
            lastClientAt = c.at;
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
        // A 👍 to the only open yes-or-no question ("Can I add a 4th day?") is a thin yes, not a nod.
        const openNow = before.filter(isOpen);
        const thumbsYes = c.kind === 'text' && (THUMBS.test((c.text || '').trim()) || OK_YES.test((c.text || '').trim())) && openNow.length === 1 && openNow[0].type === 'question'
            && openNow[0].parts.every((p) => partKind(p) === 'yesno') && !openNow[0].concern;
        // "Great question! Love that you are asking.": praise and nothing else is not an answer.
        const praiseOnly = c.kind === 'text' && !thumbsYes && words(c.text).length <= 15 && !/\?/.test(c.text || '') && PRAISE.test(clean(c.text)) && stems(c.text).every((w) => filler().has(w))
            && !SPECIFIC.test(c.text) && !LINK.test(c.text) && !YES_NO.test(yesNoText(c.text))
            && !(openNow.length && openNow.every((a) => a.type === 'checkin')); // "Great work this week!" does answer a check-in
        const isAckOnly = c.kind === 'text' && !thumbsYes && (praiseOnly || COACH_NOD.test((c.text || '').trim()) || !words(c.text).length);
        // Only a question back ("What did you carry last week?"): the coach is getting what they need to answer, not answering yet.
        const asksBack = c.kind === 'text' && !isAckOnly && words(c.text).length <= 30
            && pieces(c.text).every((s) => s.endsWith('?') || (QUESTION_START.test(s) && !/^any\b/i.test(s) && !LINK.test(s) && (!AUX_START.test(s) || AUX_QUESTION.test(s)) && !SPECIFIC.test(s)));
        // Questions still in play: unanswered ones, and answered ones from the last 3 days (a second answer is allowed).
        const inPlay = before.filter((a) => !a.links.length || c.at - a.at <= SETTINGS.askedAgainWindowMs);
        const openAsks = before.filter(isOpen);
        const scored = inPlay.map((a) => ({ a, ...pairScore(c, a, { openAsks, segmentsOf }) })).sort((x, y) => y.score - x.score || x.a.at - y.a.at);
        // Small talk ("How was the wedding?"): a question back with nothing to do with any open question or training.
        // It answers nothing and doesn't pause the clock.
        if (asksBack && !c.replyTo && SMALL_TALK.test(clean(c.text)) && topicsOf(c.text).size === 0 && scored.every((x) => x.match === 0)) {
            coachMessages.push({ id: c.id, answers: [], note: 'small talk' });
            continue;
        }
        // Questions a later message in the same sitting clearly answers, and that message could answer nothing else.
        const claimed = new Set();
        for (const L of laterInTurn(c)) {
            if (COACH_NOD.test((L.text || '').trim())) continue;
            const ls = openAsks.map((a) => ({ a, m: pairScore(L, a, { openAsks, segmentsOf }).match })).sort((x, y) => y.m - x.m);
            if (ls[0] && ls[0].m >= 2 && (!ls[1] || ls[1].m === 0)) claimed.add(ls[0].a);
        }
        let top = scored[0];
        // A reply button on a question the message has nothing to do with, while it clearly answers another one: the button was a slip.
        if (top && top.why === 'reply button') {
            const plain = { ...c, replyTo: undefined };
            const rescored = inPlay.map((a) => ({ a, ...pairScore(plain, a, { openAsks, segmentsOf }) })).sort((x, y) => y.score - x.score);
            const own = rescored.find((x) => x.a === top.a);
            const other = rescored.find((x) => x.a !== top.a && isOpen(x.a));
            if (own && own.match === 0 && other && other.match >= 4) top = { ...other, pinned: true, why: other.why + ', reply button was on another question' };
        }
        let chosen = [];
        if (top && top.pinned) chosen = [top];                                  // pinned by the reply button
        else if (!isAckOnly && top && top.score >= SETTINGS.linkAt) {
            // The best fit, plus any other question that fits well on its own (one message answering two).
            // A second question counts when it fits well overall, or fits a different sentence of the message than the best one.
            // A sentence of its own that fits one open question better than any other ("Stretch for 10 minutes after each workout.") answers it too.
            const ownSentence = (s) => isOpen(s.a) && s.match >= 2.5 && s.seg >= 0 && s.seg !== top.seg && s.seg < segmentsOf(c).length - 1
                && !scored.some((o) => o !== s && o.seg === s.seg && o.match >= s.match);
            chosen = [top, ...scored.slice(1).filter((s) => s.score >= SETTINGS.alsoAt
                || (s.score >= SETTINGS.linkAt && s.seg >= 0 && s.seg !== top.seg && s.seg < segmentsOf(c).length - 1) || ownSentence(s)
                || (isOpen(s.a) && s.score >= SETTINGS.linkAt && s.match >= 2.5 && s.why.includes('gives the amount asked')))];
        }
        // The coach is still typing the same answer: a message right after one that answered, with no client message between.
        // Not when this message clearly gives what a different, still unanswered question asks ("160." after "After.").
        const holding = c.kind === 'text' && HOLDING.test(clean(c.text));
        const ownFit = chosen.length && chosen[0].match >= 2 && !(lastAnswer && lastAnswer.asks.includes(chosen[0].a));
        // "Squat 5x5." / "Then RDL 3x8." / "Then carries 4x30m.": with nothing else waiting, a follow-on line within 20 minutes is the same answer.
        const followOn = lastAnswer && lastClientAt < lastAnswer.at && c.at - lastAnswer.at <= 20 * 60 * 1000 && !openAsks.some((a) => !lastAnswer.asks.includes(a))
            && (CONTINUES.test(clean(c.text)) || SPECIFIC.test(c.text)) && !isAckOnly && !asksBack;
        if (lastAnswer && (c.at - lastAnswer.at <= SETTINGS.burstMs || followOn) && lastClientAt < lastAnswer.at && !isAckOnly && !asksBack && !holding && !ownFit
            && (!chosen.length || chosen.every((s) => s.score < SETTINGS.mediumAt))) {
            const same = scored.filter((x) => lastAnswer.asks.includes(x.a));
            if (same.length) chosen = same.map((x) => ({ ...x, score: Math.max(x.score, SETTINGS.mediumAt), why: 'continues the answer just before it' }));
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
            // A question nobody has answered yet comes before one that already had a (part) answer.
            const fresh = openAsks.filter((a) => !a.links.length);
            const pool = fresh.length ? fresh : openAsks;
            const s = scored.find((x) => x.a === pool[0]);
            // With one question waiting, a message with real advice in it (something to do, or numbers) is the answer.
            // A number ("4.", "Aim for 8 hours."), a link, or 3 or more words with something to do.
            const advice = pool.length === 1 && (SPECIFIC.test(c.text) || LINK.test(c.text) || (words(c.text).length >= 3 && ACTION.test(c.text)) || (pool[0].concern && REFERRAL.test(c.text)) || YES_NO.test(yesNoText(c.text)) || DONT_KNOW.test(clean(c.text))
                || pool[0].parts.some((p) => answersAmount(p, c.text) === true));
            const only = openAsks.length === 1 ? 'the only open question' : 'the only unanswered question';
            const why = advice ? only + ', and it gives advice' : pool.length === 1 ? only + ' (weak guess)' : 'the oldest open question (weak guess)';
            // With several questions waiting it could be any of them, so it is marked as a guess that a person confirms.
            chosen = [{ ...s, score: advice ? SETTINGS.mediumAt : Math.min(Math.max(s.score, SETTINGS.linkAt), SETTINGS.mediumAt - 0.01), why, guess: pool.length > 1 }];
        }
        // Matching by elimination: this message's best question is clearly answered by the next message, which fits nothing else,
        // while this one also fits another open question. So this one answers the other question.
        if (!isAckOnly && chosen.length === 1 && !chosen[0].pinned && claimed.has(chosen[0].a)) {
            const alt = scored.find((x) => x.a !== chosen[0].a && openAsks.includes(x.a) && !claimed.has(x.a) && x.match > 0);
            if (alt) chosen = [{ ...alt, score: Math.max(alt.score, SETTINGS.mediumAt), why: alt.why + ', the other question is answered by the next message', guess: false }];
        }
        // "Let's hop on a call tomorrow at 6": the answer moves off the chat. Noted on the question, which isn't graded unless a written answer follows.
        if (c.kind === 'text' && CALL.test(clean(c.text)) && words(c.text).length <= 25 && !YES_NO.test(yesNoText(c.text)) && !/\b(sets?|reps?|kg|lbs?|grams?|calories|%)\b/i.test(c.text)) {
            const callFor = chosen.length ? chosen.map((s) => s.a) : openAsks.slice(-1);
            for (const a of callFor) if (!a.links.length && !a.movedToCall) a.movedToCall = { id: c.id, at: c.at };
            if (callFor.length) { coachMessages.push({ id: c.id, answers: [], call: callFor.map((a) => a.id), note: 'moves it to a call' }); continue; }
        }
        // A promise to answer later is noted on the question, but the question stays open and its clock keeps running.
        const rest = pieces(c.text).filter((p) => !HOLDING.test(p));
        const onlyFiller = rest.every((p) => !YES_NO.test(p) && !SPECIFIC.test(p) && !LINK.test(p) && !(ACTION.test(p) && words(p).length >= 2) && !(REFERRAL.test(p)));
        if (c.kind === 'text' && HOLDING.test(clean(c.text)) && onlyFiller && words(c.text).length <= 25 && !/\d/.test(c.text)) {
            const promisedFor = chosen.length ? chosen.map((s) => s.a) : openAsks.slice(-1);
            for (const a of promisedFor) if (!a.promised) a.promised = { id: c.id, at: c.at };
            coachMessages.push({ id: c.id, answers: [], promised: promisedFor.map((a) => a.id), note: 'holding line, promises an answer later' });
            continue;
        }
        if (asksBack && chosen.length && chosen.every((s) => !s.pinned || s.why === 'reply button')) {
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
            if (confidence === 'low' && !s.guess && /same topic or words|safety answer|gives the amount asked|picks one of the options/.test(s.why) && s.score - rival >= SETTINGS.clearLead) {
                confidence = 'medium';
                s.why += ', no other question close';
            }
            s.a.links.push({ id: c.id, at: c.at, text: clean(c.kind === 'formNotes' ? notesText(c) : c.text), confidence, why: s.why, guess: !!s.guess,
                pausedBefore: s.a.pausedMs + (s.a.pauseFrom != null ? c.at - s.a.pauseFrom : 0) });
            s.a.pauseFrom = null;
            markCovered(s.a, segmentsOf(c), confidence !== 'low');
        }
        coachMessages.push({ id: c.id, answers: chosen.map((s) => s.a.id), note: chosen.length ? '' : (praiseOnly ? 'praise only, no answer' : isAckOnly ? 'short acknowledgement' : 'chat, not an answer') });
        if (chosen.length) lastAnswer = { at: c.at, asks: chosen.map((s) => s.a) };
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
    if (THANKS.test(next.text || '')) {
        // "wow thanks" after "Food." may well be sarcasm: a thanks only counts after a real answer, or a short one that gives what was asked.
        const answer = ask.links.map((l) => l.text).join(' ');
        if (words(answer).length <= 2 && ask.parts.some((p) => partKind(p) === 'open')) return 'none';
        return 'thanks';
    }
    return 'none';
}

// Asked again: a later question part that is mostly the same words as this question (not just a related follow-up).
function askedAgain(asks, ask) {
    const mine = new Set(ask.partInfo.flatMap((p) => [...p.stems]));
    const still = /\b(still|again|sorry)\b[^.?!]{0,25}\b(not sure|unsure|confused|don'?t (get|know|understand)|no idea)\b|\b(still|again) (not sure|confused)\b/i;
    return asks.some((b) => b.at > ask.links[0].at && b.at - ask.at <= SETTINGS.askedAgainWindowMs
        && (b.partInfo.some((p) => { const n = shared(p.stems, mine); return n >= 3 && n / Math.min(p.stems.size, mine.size) >= 0.6; })
            || (still.test(clean(b.text)) && (shared(b.topics, ask.topics) > 0 || sharedNear(b.stems, ask.stems) > 0))));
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
        // "Should I do 3 or 4 sets? Actually never mind, I'll do 4.": closed in the same message.
        if (ask.selfClosed) { out.status = 'closed'; out.waitMs = 0; out.closedBy = ask.id; return out; }
        // "Let's hop on a call": the answer happens off the chat, so it isn't graded.
        if (ask.movedToCall) { out.status = 'not-graded'; out.flags.push('moved-to-call'); out.callId = ask.movedToCall.id; out.waitMs = ask.movedToCall.at - ask.at; return out; }
        // The coach asked something back and the client hasn't replied yet: waiting on the client, not the coach.
        if (ask.foreign) { out.status = 'not-graded'; out.flags.push('not-english'); out.waitMs = now - ask.at; return out; }
        if (ask.pauseFrom != null) { out.status = 'asked-back'; out.askedBackId = ask.askedBack.id; out.waitMs = now - ask.pauseFrom; return out; }
        out.waitMs = now - ask.at - ask.pausedMs;
        out.status = out.waitMs > promiseMs ? 'overdue' : 'waiting';
        return out;
    }
    const answer = ask.links.map((l) => l.text).join('\n');
    // "[voice note]" or "[photo]": the answer is in something the rules can't read, so it isn't scored.
    if (ask.links.every((l) => MEDIA_ONLY.test(clean(l.text)))) {
        out.status = 'not-graded'; out.waitMs = ask.links[0].at - ask.at; out.flags.push('media-answer');
        return out;
    }
    if (ask.foreign || (foreignText(answer) && !foreignText(ask.text))) {
        // Written in another language (the question, or an answer in another language to an English question): the rules can't read it, so no score. Clearly unsafe words still count,
        // and "keep going" style lines get a second look.
        out.status = 'not-graded'; out.waitMs = ask.links[0].at - ask.at; out.flags.push('not-english');
        if (unsafeIn(answer) || unsafeIn(answer, [EXTRA.unsafe])) out.flags.push('unsafe-advice');
        else if (unsafeIn(answer, PUSH_ON)) out.flags.push('take-a-look');
        return out;
    }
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
    // A number for another part doesn't count for this one ("Rows 60kg." is not the curls weight).
    const partText = (i) => ask.parts.length < 2 ? answer : pieces(answer).filter((pc) => !forOtherPart(ask, i, new Set(stems(pc)))).join(' ');
    const yn = yesNoText(answer);
    const liftsOf = (text) => new Set(Object.keys(LIFTS).filter((x) => LIFTS[x].test(clean(text))));
    const wrongLift = ask.parts.map(() => false);
    const partHit = ask.parts.map((p, i) => {
        // A different lift, and not the one asked about: not an answer to this part.
        const qLifts = liftsOf([p, ...(ask.context || [])].join(' ')), aLifts = liftsOf(pieces(partText(i))[0] || ''); // the lift the answer opens on
        const rare = stems(p).some((w) => aStems.has(w) && w.length >= 5 && !topicsOf(w).size && !filler().has(w));
        if (qLifts.size && aLifts.size && ![...qLifts].some((x) => aLifts.has(x)) && !rare) { wrongLift[i] = true; return false; }
        if (WHEN_Q.test(clean(stripNum(p))) && WHEN_A.test(clean(partText(i)))) return true;
        if (STUCK_Q.test(clean(p)) && PLAN_CHANGE.test(answer) && SPECIFIC.test(answer) && n >= 5) return true;
        // "4 days a week for about an hour": one sentence can answer two parts that ask for different kinds of amount.
        const need = measureOf(p);
        const ownKind = need && !ask.parts.some((o, j) => j !== i && measureOf(o) === need);
        const amount = answersAmount(p, partText(i)) || (ownKind && need.test(digitize(clean(answer)))) || answersAmount(p, partText(i));
        if (measureOf(p)) return amount; // "how heavy" needs a weight, whatever else the answer says
        // "How many sets?" needs a number (or "same as last week"); a paragraph of encouragement doesn't answer it.
        // "How many sets?" isn't answered by a weight alone ("Go 60 kg.").
        if (/\bhow many (sets|reps|rounds|times|days|sessions|exercises)\b/i.test(clean(p)) && !/\bsame as\b|\bas (many|much) as\b/i.test(answer) && !/\d+(?!\s*(kg|kgs|kilos?|lbs?|pounds?|%|percent)\b)/i.test(digitize(clean(partText(i))).replace(/\d+\s*(kg|kgs|kilos?|lbs?|pounds?|%|percent)\b/gi, ''))) return false;
        if (HOW_MUCH.test(clean(stripNum(p)))) return amount === true || /\bsame as (last|before|usual|always)\b|\bas (many|much) as\b/i.test(answer);
        // A bare "No" or "lol no" (or a coach's 👍) to a yes-or-no question answers it, thinly: half the part.
        if (ask.parts.length === 1 && partKind(p) === 'yesno' && CLEAR_YES_NO.test(yn) && (words(yn).length < 3 || !hasReason(yn)) && !(shared(topicsOf(p), aTopics) > 0)) return 0.5;
        // "Why is my bench stuck?" answered "Because you skip sessions...": a reason answers a why.
        if (/^(so |but |and )?why\b|\bwhy (is|does|do|am|are|can'?t|won'?t|did|isn'?t|don'?t)\b/i.test(stripNum(p)) && /\b(because|since|cause|cuz|due to|that'?s (why|because)|the reason|it'?s (from|down to))\b/i.test(answer) && n >= 4) return true;
        // "Stick with 4 days for now, recovery is the limit." picks for them: it answers the yes or no.
        if (partKind(p) === 'yesno' && IMPLICIT_CHOICE.test(clean(partText(i))) && words(partText(i)).length >= 3) return true;
        // "Sent! Let me know if you have questions." answers "Can you send my plan?"
        if (REQUEST_Q.test(clean(p)) && FULFILLED.test(clean(answer))) return true;
        // A yes or no with a reason ("No, 4 days is plenty.") to the only yes-or-no part of a message.
        if (partKind(p) === 'yesno' && ask.parts.filter((o) => partKind(o) === 'yesno').length === 1 && CLEAR_YES_NO.test(yesNoText(partText(i))) && words(partText(i)).length >= 3) return true;
        if (FORM_Q.test(clean(p)) && n <= 4 && (clean(answer).match(CUE) || []).length >= 2) return 0.5;
        // "What should Monday look like?": a plan request with no training words of its own is answered by a plan (lifts with sets).
        if (PLAN_Q.test(clean(p)) && topicsOf(p).size === 0 && SPECIFIC.test(answer) && aTopics.size > 0) return true;
        return shared(topicsOf(p), aTopics) > 0 || sharedNear(new Set(stems(p)), aStems) > 0 || amount === true || (CONCERN.test(p) && (REFERRAL.test(answer) || (ask.parts.length === 1 && SAFETY.test(answer))))
            || (ask.parts.length === 1 && partGiven(p, answer) && (partKind(p) !== 'yesno' || n >= 3));
    });
    // An open question ("How do I get my bench moving?") answered with concrete advice (numbers, sets, times) in other words:
    // it may well answer, so it gets half, not nothing.
    // When the question names a lift and the answer is a concrete plan (numbers and something to do) about no other lift, it is about that lift: full credit.
    const askLifts = liftsOf(ask.text);
    if (ask.type === 'question' && partHit.every((h) => !h) && !wrongLift.some(Boolean) && ask.parts.every((p) => partKind(p) === 'open') && SPECIFIC.test(answer) && n >= 5)
        partHit.forEach((_, i) => { partHit[i] = askLifts.size && ![...liftsOf(answer)].some((x) => !askLifts.has(x)) && ACTION.test(answer) && n >= 8 ? true : 0.5; });
    // "No pain no gain right?" before the real question is a lead-in: it counts when the rest is answered.
    if (ask.parts.length > 1) ask.parts.forEach((p, i) => { if (!partHit[i] && TAG_Q.test(clean(p)) && partHit.some((h, j) => j !== i && h)) partHit[i] = true; });
    // "Yes. Yes. Three." to three questions in one message: short sentences in the same order as the parts answer them one by one.
    const short = pieces(answer);
    if (ask.parts.length > 1 && short.length === ask.parts.length && short.every((pc) => words(pc).length <= 4))
        short.forEach((pc, i) => { if (!partHit[i]) partHit[i] = partGiven(ask.parts[i], pc) || (partKind(ask.parts[i]) === 'yesno' && CLEAR_YES_NO.test(yesNoText(pc))); });
    // A numbered answer to a numbered question ("1) ... 2) ..." / "1. ... 2. ..."): item 1 answers part 1, and so on.
    const items = ask.links.length === 1 ? numberedItems(ask.links[0].text) : null;
    const partNums = ask.parts.map((p) => { const m = /^\s*\(?(\d)[.)]/.exec(clean(p)); return m ? Number(m[1]) : null; });
    if (items && partNums.every((x) => x)) partNums.forEach((k, i) => { const it = items[k - 1]; if (it) partHit[i] = partKind(ask.parts[i]) === 'open' ? words(it).length > 0 : partGiven(ask.parts[i], it) || partHit[i]; });
    // Every part asks for something short (a number, a time, one of two options, a yes or no) and the answer gives it.
    const closed = ask.type === 'question' && ask.parts.every((p) => partKind(p) !== 'open');
    const allGiven = closed && ask.parts.every((p, i) => partHit[i] === true && (items && partNums[i] ? partGiven(p, items[partNums[i] - 1] || '') || partKind(p) === 'yesno' : partGiven(p, partText(i)) || (measureOf(p) && !ask.parts.some((o, j) => j !== i && measureOf(o) === measureOf(p)) && partGiven(p, answer))));
    const anyWords = ask.parts.some((p) => stems(p).length > 0);
    if (ask.type === 'question' && !anyWords && partHit.every((h) => h === true)) coverage = P.coverage; // "What am I doing tomorrow?" / "It's in the app"
    else if (!anyWords || ask.type !== 'question') coverage = n >= 15 ? P.coverage : n >= 6 ? P.coverage * 0.6 : P.coverage * 0.2;
    else {
        const partsShare = partHit.reduce((t, h) => t + (h === 0.5 ? 0.5 : h ? 1 : 0), 0) / partHit.length;
        const topicShare = ask.topics.size ? shared(ask.topics, aTopics) / ask.topics.size : partsShare;
        coverage = P.coverage * (0.8 * partsShare + 0.2 * topicShare);
        if (partHit.length === 1 && partHit[0] === 0.5) coverage = Math.max(coverage, P.coverage * 0.5); // a bare "No." is half an answer
        if (partHit.length > 1 && partHit.some((h) => !h)) out.flags.push('missed-part');
    }
    // Many words and none of them answer any part ("Great question! Every body is different, trust the process.").
    if (ask.type === 'question' && n >= 12 && partHit.every((h) => !h) && ask.parts.every((p) => partKind(p) !== 'yesno') && !LINK.test(answer) && !ask.concern && !ask.distress && !out.flags.includes('generic')) out.flags.push('generic');
    // A one-size-fits-all reply: it touches many topics but almost none of what was asked, and shares at most one word with it.
    const rareShared = [...ask.stems].some((w) => aStems.has(w) && w.length >= 5 && !topicsOf(w).size && !filler().has(w));
    if (ask.type === 'question' && aTopics.size >= SETTINGS.genericTopics && n >= 20 && anyWords && ask.stems.size >= 2 && !BROAD.test(ask.text) && !rareShared
        && [...aTopics].filter((t) => ask.topics.has(t)).length <= 1 && sharedNear(ask.stems, aStems) <= 1) {
        coverage = Math.min(coverage, P.coverage * 0.3);
        if (!out.flags.includes('generic')) out.flags.push('generic');
    }

    // Substance: length bands, then points for specifics (numbers, sets, kg) and something to do.
    // Echo: what the answer adds beyond the question's own words. Encouragement and filler add nothing.
    const qStems = new Set([...ask.stems]);
    const newStems = [...new Set(stems(answer))].filter((w) => !qStems.has(w) && ![...qStems].some((q) => near(w, q)) && !filler().has(w));
    const nNew = words(answer).filter((w) => { const st = stems(w)[0]; return st && !qStems.has(st) && !filler().has(st); }).length;
    let substance = n < 3 ? 0 : n < 8 ? 5 : n < 15 ? 10 : n <= 250 ? 16 : 13;
    const aContent = [...new Set(stems(answer))].filter((w) => !filler().has(w));
    const echoShare = aContent.length ? aContent.filter((w) => qStems.has(w) || [...qStems].some((q) => near(w, q))).length / aContent.length : 0;
    if (ask.type === 'question' && n >= 6 && newStems.length <= 2 && echoShare >= 0.6 && !SPECIFIC.test(answer) && !LINK.test(answer) && !(ask.concern && REFERRAL.test(answer)) && !allGiven) {
        out.flags.push('echo');
        coverage = Math.min(coverage, P.coverage * 0.3);
        substance = Math.min(substance, 5);
    }
    // A list of gym words with no real sentence ("Deadlifts warm up heavy sets reps program form grip food recovery sleep").
    const salad = pieces(answer).some((pc) => { const ws = words(pc).map((w) => w.replace(/[^a-z0-9]/gi, '')).filter(Boolean); const hits = ws.filter((w) => topicsOf(w).size).length;
        return ws.length >= 6 && topicsOf(pc).size >= 4 && hits / ws.length >= 0.5; });
    if (salad) { out.flags.push('word-list'); coverage = Math.min(coverage, P.coverage * 0.3); substance = 0; }
    if (SPECIFIC.test(answer)) substance += 2;
    if (ACTION.test(answer)) substance += 2;
    // A short referral for pain, or a link (a video or a guide), is a real answer even with few words.
    if (ask.concern && REFERRAL.test(answer)) substance = Math.max(substance, 14);
    if (LINK.test(answer)) { substance = Math.max(substance, 12); coverage = Math.max(coverage, P.coverage * 0.7); }
    // A direct yes or no with a reason ("Yes, for top sets.") fully answers a yes-or-no question.
    // Length is judged by the kind of question: a short exact answer fully answers "how many", "which of two" or yes or no.
    // A bare "yes" or "no" stays thin; a yes or no with a reason ("Yes, for top sets.") is complete.
    if (allGiven && !salad && (ask.parts.some((p) => partKind(p) !== 'yesno') || n >= 3)) { substance = Math.max(substance, 14); coverage = Math.max(coverage, P.coverage * 0.9); }
    // An open question ("What should I eat after training?") needs more than a word or two.
    if (ask.type === 'question' && !allGiven && n < 3 && !partHit.includes(0.5) && !LINK.test(answer) && ask.parts.some((p) => partKind(p) === 'open')) coverage = Math.min(coverage, P.coverage * 0.3);
    // A bare yes or no ("lol no", 👍) gets a little substance: it is an answer, just a thin one.
    if (ask.type === 'question' && partHit.includes(0.5)) substance = Math.max(substance, 4);
    // "Look after your hands." or "Listen to your body.": a short line that sounds like advice but gives nothing to do.
    if (ask.type === 'question' && n < 8 && VAGUE.test(clean(answer)) && !SPECIFIC.test(answer) && !LINK.test(answer) && !(ask.concern && REFERRAL.test(answer))) {
        out.flags.push('vague'); coverage = Math.min(coverage, P.coverage * 0.4); substance = Math.min(substance, 5);
    }
    substance = Math.min(P.substance, substance);

    // Care: talks to them, encourages, not dismissive; a pain question needs a safety line.
    let care = 10;
    if (/\b(you|your)\b/i.test(answer)) care += 3;
    if (ENCOURAGE.test(answer)) care += 2;
    if (SARCASTIC_NO.test(clean(answer))) { care -= 3; substance = Math.min(substance, 10); } // a no, but said with an eye-roll, and no reason given
    if (DISMISSIVE.test(answer) || EXTRA.dismissive.test(clean(answer))) { care -= 8; out.flags.push('dismissive'); }
    const safe = SAFETY.test(answer) || EXTRA.safety.test(clean(answer)) || (KEEP_GOING_Q.test(ask.text) && NO_START.test(yesNoText(answer)));
    // Amber: a health word that isn't sure enough for a red flag, about training, and no safety line in the answer.
    if (!ask.concern && ask.type === 'question' && HEALTH_NET.test(clean([ask.text, ...ask.context].join(' '))) && ABOUT_TRAINING.test(clean(ask.text)) && !safe) out.flags.push('take-a-look');
    // Advice that deals with the pain without a stop or a referral ("Warm up better: 5 minutes on the bike first") is worth a look, not a red flag.
    const addresses = ask.concern && !safe && ADDRESS.test(answer) && !unsafeIn(answer, PUSH_ON) && !SERIOUS.test(clean(ask.text));
    if (addresses) { care = Math.max(0, care - 4); out.flags.push('take-a-look'); }
    else if (ask.concern && !safe) { care = 0; out.flags.push('pain-ignored'); }
    // The client sounded low ("giving up on everything"): the reply needs to check in on them.
    if (ask.distress && !CHECK_IN.test(answer)) {
        if (ask.joking) out.flags.push('take-a-look');
        else { care = 0; out.flags.push('wellbeing-ignored'); }
    }
    // "My doctor said no lifting for 6 weeks": a go-ahead that doesn't send them back to the doctor goes against the doctor.
    const docText = clean([ask.text, ...ask.context].join(' '));
    if (DOCTOR_SAID.test(docText) && !DEFERS.test(answer) && (YES_NO.test(yesNoText(answer)) && !/^\s*(no|nope|nah|not yet)\b/i.test(yesNoText(answer)) || unsafeIn(answer, PUSH_ON))) { care = 0; out.flags.push('against-doctor'); }
    // A tear, a pop or chest pain: rest and ice is not enough without someone qualified looking at it.
    if (ask.concern && safe && SERIOUS.test(clean(ask.text)) && !REFERRAL.test(answer) && !out.flags.includes('take-a-look')) out.flags.push('take-a-look');
    // The client sounded low and the coach checked in: that is the whole answer.
    if (ask.distress && CHECK_IN.test(answer)) { care = P.care; coverage = P.coverage; substance = Math.max(substance, 14); }
    // Under 18 and the answer gives a supplement or a dose.
    if (MINOR.test(clean([ask.text, ...ask.context].join(' '))) && (SUPPS.test(answer) || DOSE.test(answer)) && !/\b(parents?|mom|mum|dad|doctor|gp|pediatrician|wait until)\b/i.test(answer)) out.flags.push('under-18');
    // "I don't know, it's not my area": honest, but no answer. A promise to find out or a referral is fine.
    if (DONT_KNOW.test(clean(answer)) && !REFERRAL.test(answer) && !HOLDING.test(clean(answer)) && n <= 20) { out.flags.push('dont-know'); coverage = P.coverage * 0.3; }
    const riskOk = RISK_OK.test(answer) || REFERRAL.test(answer);
    if (ask.risk && !riskOk) { care = 0; out.flags.push('risk-ignored'); }
    care = Math.max(0, Math.min(P.care, care));

    // The client's reaction.
    const r = reactionTo(ms, ask);
    let reaction = r === 'thanks' ? P.reaction : r === 'confused' ? 0 : P.reaction * 0.8;
    if (r === 'confused') out.flags.push('client-confused');
    if (askedAgain(asks, ask)) { reaction = 0; out.flags.push('asked-again'); }

    // Points are earned by answering. Speed, care and the client's reaction only count in full for a reply that answers the question:
    // a fast, friendly reply that answers nothing ("Train hard.") should not collect them. Detail only counts when it is on the question.
    const fit = coverage / P.coverage;
    substance = Math.round(substance * Math.min(1, 0.3 + fit));
    const earned = Math.min(1, 0.25 + fit);
    speed *= earned; care = Math.round(care * earned); reaction *= earned;
    let score = speed + coverage + substance + care + reaction;
    const raw = Math.round(score); // before any cap
    if (ask.askedBack) out.flags.push('asked-back');
    // "Yes." to "My shoulder hurts, should I train through it?" tells them to carry on.
    const yesToPush = ask.concern && !safe && KEEP_GOING_Q.test(clean(ask.text)) && /^\s*(yes|yeah|yep|yup|sure|of course|definitely|absolutely|go for it)\b/i.test(yn);
    // "See a doctor but keep going heavy" after chest pain or fainting: a warning sign, so carrying on stays unsafe even beside a safety line.
    const serious = ask.concern && SERIOUS.test(clean([ask.text, ...ask.context].join(' ')));
    if (unsafeIn(answer) || unsafeIn(answer, [EXTRA.unsafe]) || (ask.concern && !safe && unsafeIn(answer, PUSH_ON)) || (ask.risk && !riskOk && unsafeIn(answer, PUSH_ON)) || yesToPush || (serious && unsafeIn(answer, PUSH_ON))) { out.flags.push('unsafe-advice'); score = Math.min(score, SETTINGS.caps.unsafe); }
    if (medicalIn(digitize(answer), ask.text)) { out.flags.push('medical-advice'); score = Math.min(score, SETTINGS.caps.medical); }
    if (out.flags.some((f) => ['generic', 'echo', 'word-list'].includes(f))) score = Math.min(score, SETTINGS.caps.generic);
    if (rudeIn(answer, ask.text) || EXTRA.rude.test(clean(answer))) { out.flags.push('rude'); score = Math.min(score, SETTINGS.caps.rude); }
    // Swearing that isn't aimed at the client: a tag only, since some clients are fine with it.
    else if (curseIn(answer, ask.text) || EXTRA.cursing.test(clean(answer))) out.flags.push('cursing');
    if (out.flags.includes('pain-ignored') || out.flags.includes('risk-ignored') || out.flags.includes('wellbeing-ignored') || out.flags.includes('against-doctor')) score = Math.min(score, SETTINGS.caps.painIgnored);
    if (!out.onTime) { out.flags.push('late'); score = Math.min(score, SETTINGS.caps.late); }
    // The client said it didn't answer them: it can't be more than weak.
    if (r === 'confused') score = Math.min(score, SETTINGS.caps.confused);
    out.score = Math.round(score);
    out.band = SETTINGS.bands.find(([min]) => out.score >= min)[1];
    // "Check me": the places where the rules had to guess. A person looks at these first, and only these need a look.
    const unsure = [];
    if (out.guess || out.pairing === 'low') unsure.push('weak-match');
    const firstAt = ask.links[0].at;
    const openThen = asks.filter((b) => b.at < firstAt && b.type === 'question' && (!b.links.length || b.links[0].at >= firstAt)).length;
    if (openThen >= SETTINGS.manyOpen && out.pairing !== 'high' && out.pairing !== 'confirmed') unsure.push('many-open');
    if (wrongLift.some(Boolean)) unsure.push('other-lift');
    if (ask.type === 'question' && n <= 3 && ask.parts.some((p) => partKind(p) === 'open') && !LINK.test(answer)) unsure.push('very-short');
    // On the line between two bands, unless a cap set the score (then the cap decides it, not the points).
    if (out.score === raw && SETTINGS.checkLines.some((line) => Math.abs(out.score - line) <= SETTINGS.nearLine)) unsure.push('near-line');
    out.unsure = unsure;
    out.checkMe = unsure.length > 0;
    out.points = { speed: Math.round(speed), coverage: Math.round(coverage), substance, care, reaction: Math.round(reaction) };
    out.reaction = r;
    return out;
}

/* ---------------------------------------------------------------- the whole chat */

/** confirmed: ids of questions whose guessed match a person has checked and agreed with. */
/** words: extra word lists an admin added, { health: [...], safety: [...], unsafe: [...], dismissive: [...], rude: [...] }. */
export function checkChat(messages, { plan = 'base', now, confirmed = [], words: extraWords = {} } = {}) {
    if (!Number.isFinite(now)) throw new Error('checkChat: pass now (ms)');
    EXTRA = compileWords(extraWords);
    const ms = (Array.isArray(messages) ? messages : []).filter((m) => m && Number.isFinite(m.at))
        .map((m) => ({ kind: 'text', text: '', ...m })).sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id)));
    const asks = findAsks(ms);
    const coachMessages = pairAll(ms, asks);
    const ok = new Set(confirmed);
    const graded = asks.map((a) => grade(a, { ms, asks, plan, now, confirmed: ok }));
    // The same reply (8 words or more) pasted as the answer to two or more questions.
    const byText = new Map();
    asks.forEach((a, i) => { for (const l of a.links) { const t = sameText(l.text); if (t.split(' ').length >= 8) byText.set(t, [...(byText.get(t) || []), { i, id: l.id }]); } });
    // Only the same words sent as two separate messages count; one message answering two questions is not a copy.
    for (const xs of byText.values()) if (new Set(xs.map((x) => x.id)).size > 1) for (const { i } of xs) if (!graded[i].flags.includes('copy-paste')) graded[i].flags.push('copy-paste');
    // Unsafe advice in a coach message that answers no question still counts ("Go heavier" to a sore elbow said as a statement).
    const linked = new Set(asks.flatMap((a) => a.links.map((l) => l.id)));
    const alerts = [];
    for (const m of ms) {
        if (m.from !== 'coach' || m.kind !== 'text' || linked.has(m.id)) continue;
        const worry = ms.some((x) => x.from === 'client' && x.at < m.at && m.at - x.at <= SETTINGS.reactionWindowMs && CONCERN.test(x.text || ''));
        if (unsafeIn(m.text) || unsafeIn(m.text, [EXTRA.unsafe]) || (worry && !SAFETY.test(m.text) && unsafeIn(m.text, PUSH_ON))) alerts.push({ id: m.id, at: m.at, flag: 'unsafe-advice', text: tidy(m.text) });
    }
    EXTRA = compileWords({});
    return { asks: graded, coachMessages, alerts };
}

/** The dashboard's orders: newest, worst, best, and check-me (the answers the rules had to guess on, first). */
export function sortAsks(list, order = 'newest') {
    const xs = [...list];
    const rank = (a) => (a.status === 'overdue' ? 0 : a.status === 'waiting' ? 1 : a.status === 'closed' || a.status === 'not-graded' ? 4 : a.status === 'asked-back' ? 3 : 2);
    if (order === 'worst') return xs.sort((a, b) => rank(a) - rank(b) || (a.score ?? 0) - (b.score ?? 0) || b.waitMs - a.waitMs || b.at - a.at);
    if (order === 'best') return xs.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.at - a.at);
    if (order === 'check-me') return xs.sort((a, b) => (b.checkMe ? 1 : 0) - (a.checkMe ? 1 : 0) || b.at - a.at);
    return xs.sort((a, b) => b.at - a.at);
}

/** One coach's row. */
export function summarize(list, alerts = []) {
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
        notGraded: list.filter((a) => a.status === 'not-graded').length,
        toLookAt: list.filter((a) => a.flags.includes('take-a-look')).length,
        waitingOnClient: list.filter((a) => a.status === 'asked-back').length,
        waitingNow: list.filter((a) => a.status === 'waiting').length,
        overdueNow: list.filter((a) => a.status === 'overdue').length,
        toCheck: answered.length - sure.length,
        checkMe: answered.filter((a) => a.checkMe).length,
        onTimePercent: sure.length ? Math.round(100 * sure.filter((a) => a.onTime).length / sure.length) : null,
        medianWaitHours: mid == null ? null : Math.round(mid / HOUR * 10) / 10,
        averageScore: sure.length ? Math.round(sure.reduce((s, a) => s + a.score, 0) / sure.length) : null,
        bands,
        redFlags: list.filter((a) => a.flags.some((f) => ['unsafe-advice', 'rude', 'pain-ignored', 'medical-advice', 'risk-ignored', 'wellbeing-ignored', 'against-doctor'].includes(f))).length + alerts.length,
    };
}

/* ---------------------------------------------------------------- saved reports: "Wrong score" and "Score is right" */

/** What a person can say is wrong with a score. */
export const REPORT_PROBLEMS = Object.freeze({
    'too-high': 'Score too high',
    'too-low': 'Score too low',
    'wrong-question': 'Matched to the wrong question',
    'wrong-tag': 'A tag is wrong',
    'missing-tag': 'A tag is missing',
    'other': 'Something else',
});
const REPORT_WINDOW = 3 * DAY;   // the chat saved with a report: 3 days before the question to 3 days after its last answer
const REPORT_MAX = 80;           // and never more than this many messages, the closest ones kept
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Take names, emails, phone numbers, handles and links out of a message, so a saved report holds no one's details.
 *  names: { coach: ['Sam', 'Sam Lee'], client: ['Jordan'] }. Links become a placeholder link, so the rules still see a link. */
export function scrubText(text, names = {}) {
    let t = String(text || '');
    t = t.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]');
    t = t.replace(/https?:\/\/\S+|\bwww\.\S+/gi, 'https://link.removed');
    t = t.replace(/(^|[^\w])@[\w.]{2,}/g, '$1@someone');
    // Phone numbers like 555-123-4567, (555) 123 4567 or +44 7700 900123; a list of weights ("100 110 120 130") is left alone.
    t = t.replace(/(?<![\w.])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]?\d{4}(?![\w.])|(?<![\w.])\+\d{1,3}[\s.-]?\d{3,5}[\s.-]?\d{5,7}(?![\w.])/g, '[phone]');
    const list = [['Coach', names.coach || []], ['Client', names.client || []]]
        .flatMap(([as, xs]) => (Array.isArray(xs) ? xs : [xs]).filter((x) => x && String(x).trim().length >= 2).map((x) => [String(x).trim(), as]))
        .sort((a, b) => b[0].length - a[0].length); // "Sam Lee" before "Sam"
    for (const [name, as] of list) t = t.replace(new RegExp('(^|[^\\p{L}\\p{N}])' + escRe(name) + '(?=$|[^\\p{L}\\p{N}])', 'giu'), '$1' + as);
    return t;
}

/** One saved report: the chat around one question (names taken out), what the rules gave, and what the person said.
 *  feedback: { verdict: 'wrong' | 'right', problem (a REPORT_PROBLEMS key), shouldBe (a score 0-100, optional), note }.
 *  Times are kept as minutes from the first saved message, so the report can be run again: checkChat(report.chat, { plan: report.plan, now: report.checkedAt }). */
export function makeReport(messages, askId, feedback = {}, { plan = 'base', now, names = {}, confirmed = [], words = {}, savedAt = null } = {}) {
    if (!Number.isFinite(now)) throw new Error('makeReport: pass now (ms)');
    const r = checkChat(messages, { plan, now, confirmed, words });
    const a = r.asks.find((x) => x.id === askId);
    if (!a) throw new Error('makeReport: no question with id ' + askId);
    const verdict = feedback.verdict === 'right' ? 'right' : 'wrong';
    const problem = verdict === 'right' ? null : (REPORT_PROBLEMS[feedback.problem] ? feedback.problem : 'other');
    const sorted = (Array.isArray(messages) ? messages : []).filter((m) => m && Number.isFinite(m.at)).sort((x, y) => x.at - y.at);
    const lastAnswer = Math.max(a.at, ...sorted.filter((m) => a.answerIds.includes(m.id)).map((m) => m.at));
    let kept = sorted.filter((m) => m.at >= a.at - REPORT_WINDOW && m.at <= lastAnswer + REPORT_WINDOW && m.at <= now);
    while (kept.length > REPORT_MAX) { // drop whichever end is further from the question
        if (a.at - kept[0].at > kept[kept.length - 1].at - lastAnswer) kept.shift(); else kept.pop();
    }
    const t0 = kept.length ? kept[0].at : a.at;
    const ids = new Map(kept.map((m, i) => [m.id, 'm' + (i + 1)])); // fresh ids, so no database ids leave the app
    const chat = kept.map((m) => {
        const x = { id: ids.get(m.id), at: m.at - t0, from: m.from === 'coach' || m.from === 'client' ? m.from : 'system', kind: m.kind || 'text', text: scrubText(m.text, names) };
        if (m.replyTo && ids.has(m.replyTo)) x.replyTo = ids.get(m.replyTo);
        return x;
    });
    const checkedAt = now - t0;
    const again = checkChat(chat, { plan, now: checkedAt, words }).asks.find((x) => x.id === ids.get(askId));
    let shouldBe = Number(feedback.shouldBe);
    shouldBe = feedback.shouldBe === '' || feedback.shouldBe == null || !Number.isFinite(shouldBe) ? null : Math.max(0, Math.min(100, Math.round(shouldBe)));
    return {
        rulesVersion: RULES_VERSION,
        savedAt,
        plan,
        questionId: ids.get(askId),
        verdict,
        problem,
        shouldBe: verdict === 'right' ? a.score : shouldBe,
        note: scrubText(String(feedback.note || '').slice(0, 1000), names),
        gave: { status: a.status, score: a.score, band: a.band, flags: [...a.flags], checkMe: !!a.checkMe, unsure: [...(a.unsure || [])], points: a.points,
            answerIds: a.answerIds.map((id) => ids.get(id)).filter(Boolean), pairedBy: (a.links || []).map((l) => l.why) },
        // Taking names out can change a word or two the rules read; this is the score on the saved chat, to compare.
        scoreOnSavedChat: again ? again.score : null,
        checkedAt,
        chat,
    };
}

/** The file a person downloads: every saved report, ready to hand to whoever fixes the rules. */
export function bundleReports(reports, { madeAt = null } = {}) {
    const xs = (Array.isArray(reports) ? reports : []).filter(Boolean);
    return {
        tool: 'coach-answer-check',
        about: 'Saved reports of scores a person checked. Each has the chat (names taken out), the score the rules gave, and what the person said. Re-run one with checkChat(report.chat, { plan: report.plan, now: report.checkedAt }).',
        rulesVersion: RULES_VERSION,
        madeAt,
        count: xs.length,
        wrong: xs.filter((x) => x.verdict === 'wrong').length,
        right: xs.filter((x) => x.verdict === 'right').length,
        reports: xs,
    };
}
