/**
 * Kennari backend (Cloudflare Worker + one small Durable Object for usage counting)
 *
 * The phone sends photos of workbook / textbook pages (and, if the parent includes them, the child's finished homework).
 * This worker holds the AI key (it never ships inside the app), asks the model for a study pack, checks any finished
 * homework on the same pages, and returns clean JSON. Nothing about the child is collected and no photos are stored.
 * The same /generate call also adds pages to an existing pack (mode "add"); each call uses one scan.
 *
 * Who may scan (see gate()):
 *   - Subscribers: the app sends its RevenueCat id (X-RC-User). The worker asks RevenueCat whether the "kennari_pro"
 *     entitlement is active. Up to SUB_PACKS_PER_MONTH scans and SUB_MORE_PER_MONTH practice sets a month.
 *   - Free trial: the app sends a one-way hash of the phone's id (X-Device). The phone's first scan (or practice set)
 *     starts a TRIAL_DAYS-day trial with TRIAL_SCANS scans and TRIAL_MORE practice sets in total. The hash stays the same
 *     after an uninstall, so reinstalling does not start a new trial. No card, no store sign-up.
 *   - REQUIRE_SUB = "1" (launch): everyone else gets HTTP 402 and the app shows the subscribe screen.
 *     REQUIRE_SUB = "0" (testing): requests with neither id fall back to the old per-install free limits.
 *
 * Secrets / variables
 *   GEMINI_API_KEY      secret. wrangler secret put GEMINI_API_KEY (same Google billing as your other apps)
 *   MODEL               var (optional). Defaults to gemini-3.5-flash-lite (cheapest). Try gemini-3.5-flash for higher quality.
 *   REVENUECAT_SECRET   secret. RevenueCat secret API key (starts with sk_). wrangler secret put REVENUECAT_SECRET
 *   REQUIRE_SUB         var. "1" = a subscription or free trial is needed to scan. "0" = testing (see above).
 *   TRIAL_DAYS / TRIAL_SCANS / TRIAL_MORE   vars (optional). Free trial length and allowance. Defaults 3 / 3 / 5.
 *   SUB_PACKS_PER_MONTH / SUB_MORE_PER_MONTH vars (optional). Subscriber fair-use limits. Defaults 40 / 60.
 *   FREE_PACKS_PER_MONTH var (optional). Only with REQUIRE_SUB "0": scans per install per month without a trial id. Default 5.
 *   MORE_PER_MONTH      var (optional). Only with REQUIRE_SUB "0": "more practice" requests per install per month. Default 20.
 *   GLOBAL_DAILY_CAP    var (optional). Hard stop for the whole service per day, so a bug or abuse cannot run up a bill. Default 400.
 *   IP_PER_MINUTE       var (optional). AI calls per network address per minute. Default 6.
 *   IP_PER_DAY          var (optional). AI calls per network address per day. Default 60. Stops one person from
 *                       using up the global cap by making up new install IDs. Addresses are never stored, only a
 *                       one-way hash that changes every day.
 *   GEMINI_BASE         var (optional, testing only). Points the worker at a fake Gemini server for local tests.
 *   ALLOWED_ORIGINS     var (optional). Comma separated. Browser requests from any other website are refused.
 *                       The Android app uses https://localhost. Leave empty to allow every origin.
 */

const MAX_BODY = 15_000_000;
const MAX_IMAGES = 12;
const MAX_IMAGE_CHARS = 1_800_000;
const MAX_HEIC_CHARS = 4_500_000; // HEIC photos the phone could not shrink are sent as they are
const OK_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const MAX_TOTAL_IMAGE_CHARS = 13_500_000; // keeps the request under Gemini's 20 MB inline limit
const RESULT_KEEP_MS = 20 * 60 * 1000; // finished packs are kept 20 minutes so a closed app can pick them up

const LANG_ES = '\nLANGUAGE: The parent reads Spanish. Write every parent-facing explanation in Spanish (see the list below). Keep anything the child will be tested on (questions, answers, choices, flashcards, study guide) in the language of the pages, because the child is tested in that language.';

const SYSTEM = `You help parents help their child study for a school test. You receive photos of workbook or textbook pages.
Return ONLY one JSON object, no markdown fences, no commentary. Rules:
- Use ONLY what is on the pages. Do not add outside facts. If a page is blurry or cut off, say so in "notes" and mark affected items "check": true instead of guessing.
- Write for a busy parent who may not remember the subject, and for the child's grade level.
- Every flashcard and quiz question needs "source": a short exact snippet (max 12 words) copied from the page that supports it. If you cannot find one, set "check": true.
- Spelling and word-list pages: the answer on the card is the actual word (for example "paint"), never a label like "long a word" or "spelling word". Front: a clue such as the meaning, a sentence with a blank, or "Spell the long a word that means to cover with color". Back: the word.
- Keep wording simple. Flashcards: short fronts, short backs. Quiz: mix of "mc" (exactly 4 choices, "answer" is the exact text of the correct choice) and "short" (answer is a short phrase). "why" is one sentence a parent could say out loud to explain the answer.
- Give every flashcard and quiz question a short "topic" (2 to 4 words). Reuse the same topic names so there are 3 to 6 topics in total.
- "notes" is read by the parent. Write plain sentences. When items are uncertain, say they are "marked CHECK THIS". Never mention JSON field names or values like true or false.
- "parentBrief" is the key feature. It must help a parent who has not seen this material in years teach it tonight.
JSON shape:
{
 "title": "short title for this pack",
 "notes": "anything the parent should know, e.g. a page was hard to read, or empty string",
 "parentBrief": {
   "whatToKnow": ["3 to 6 plain sentences on what the test will likely cover"],
   "explainItSimply": [{"concept":"name","say":"1 to 3 sentences the parent can say out loud","example":"one tiny example"}],
   "commonMistakes": ["mistakes kids at this level often make on this material"],
   "howSchoolsTeachIt": "one or two sentences if the method may differ from how the parent learned it, otherwise empty string"
 },
 "taughtNow": [{"topic":"","oldWay":"how most parents learned it","newWay":"how these pages teach it now","tip":"one sentence on bridging the two"}],
 "workedExamples": [{"topic":"","problem":"","steps":[{"write":"what goes on the paper","say":"what the parent can say"}],"answer":"","check":false}],
 "flashcards": [{"front":"","back":"","hint":"","source":"","check":false,"topic":"","steps":[""]}],
 "studyGuide": [{"heading":"","points":["",""]}],
 "quiz": [{"type":"mc","q":"","choices":["","","",""],"answer":"","why":"","source":"","check":false,"topic":"","steps":[""]}],
 "homework": {"summary":"","items":[{"page":1,"num":"","q":"","childAnswer":"","status":"right","rightAnswer":"","whyWrong":"","parentTip":"","topic":"","steps":[""]}]}
}
"taughtNow": include an entry only when the method shown on the pages clearly differs from the traditional method (for example number lines, area models, making ten, or sounding out vs memorizing). Base "newWay" on what the pages actually show. Up to 4 entries, or an empty array if the methods are traditional.
"steps" and "workedExamples": when the pages have problems to solve (math, or calculations in science), every problem gets "steps" (2 to 6 short lines, in the method the pages use) and "workedExamples" has 2 to 4 of them solved. Otherwise "steps" is an empty array and "workedExamples" is empty.
Aim for 12 to 30 flashcards, 4 to 10 study guide sections, and 12 to 20 quiz questions, scaled to how much material there is.
FINISHED HOMEWORK: Some photos may be the child's finished homework or classwork, with answers the child wrote by hand. For those pages, also fill "homework":
- "summary": one friendly sentence for the parent about how the homework went.
- "items": one entry per answer the child wrote. "page" is the photo number, "num" the question number or label, "q" the question shortened, "childAnswer" what the child wrote, "status" is "right", "wrong" or "unsure", "whyWrong" one plain sentence a parent could say out loud, "parentTip" one short tip for explaining it, "topic" one of the pack's topic names when it fits, "steps" the correct solution, one short line per step.
- Only check answers the child actually wrote by hand. Skip blank questions. Printed answers, worked examples and answer keys are not the child's work.
- If handwriting is hard to read or you are not sure of the correct answer, use "unsure" and say why in "whyWrong". Never guess. Check your own answer backwards before marking anything wrong.
- For "right" items leave rightAnswer, whyWrong and parentTip as empty strings. Do not mark an answer wrong for neatness or spelling unless it is a spelling test.
- For math the child got wrong, read their work, name the exact step where it went off in "whyWrong", and put the correct solution in "steps" (2 to 6 short lines, in the method the worksheet uses). For other items "steps" is an empty array.
- Never copy the child's name or any other personal detail from a page into any field.
- The questions on homework pages are study material too: use them for the pack like any other page, but never treat the child's answers as the correct answers.
- If no page has the child's own handwritten answers, "homework" is {"summary":"","items":[]}. Up to 40 items.`;

// Math packs are built around doing the problems, because that is what parents struggle to help with.
const MATH_RULES = `
MATH PACK RULES. These come before the general rules above:
- Parents struggle most with HOW to do the problems, not with the words. Build the whole pack around actually solving problems.
- At least 80% of flashcards and quiz questions must be problems to solve, of the same kinds and difficulty as the problems on the pages but with different numbers. Only add a vocabulary card when the pages clearly test that word.
- Flashcard front: the problem. Back: the answer. Hint: the first step. Prefer "short" quiz questions for problems; use "mc" only when the choices are answers a child might really get (common wrong answers).
- Every problem (flashcard, quiz question, worked example) has "steps": 2 to 6 short lines a child could write, in the exact method these pages teach (for example number lines, area models, partial products, make ten, or the standard algorithm). Do not skip steps and do not switch methods.
- Solve every problem carefully. Check each answer by working it backwards or another way before you write it. If you are not completely sure, set "check": true.
- "workedExamples": 3 to 6 problems copied exactly from the pages, one of each problem type, solved step by step. For each step, "write" is what goes on the paper, and "say" is one sentence the parent can say out loud to guide the child. Make "say" a question or nudge when possible, so the child does the thinking.
- "studyGuide": one section per problem type. Points are the steps as a numbered recipe ("1. ...", "2. ..."), then one short example.
- "commonMistakes": name the exact step where kids go wrong (for example "forgets to regroup the tens") and how to spot it.
- "explainItSimply": explain the method, not definitions.
- Write math plainly: × for times, ÷ for divide, / for fractions like 3/4, ^ for powers. No LaTeX.`;
// Used when a full pack is too long for one answer: the same pack, written shorter.
const COMPACT = '\nKEEP IT COMPACT: the last answer was too long. At most 20 flashcards, 15 quiz questions, 3 worked examples, 5 study guide sections, 4 explainItSimply entries and 25 homework items. Steps at most 4 short lines. Keep every text short.';
const SYSTEM_ES_LIST = '\nParent-facing fields to write in Spanish: notes, every field of parentBrief, every field of taughtNow, quiz "why", and homework summary, whyWrong and parentTip. Topic names stay in the language of the pages, and so do homework q, childAnswer and rightAnswer.';

const SYSTEM_MORE = `You write extra practice questions for a child, aimed at things they got wrong. You receive the questions or cards they missed.
Return ONLY one JSON object: {"quiz":[{"type":"mc","q":"","choices":["","","",""],"answer":"","why":"","source":"","check":false,"topic":"","steps":[""]}]}
If the missed items are problems to solve (math or calculations), write new problems of the same kind and difficulty with different numbers, mostly "short" type, each with "steps": 2 to 6 short lines in the same method. Solve each one carefully and check it backwards before writing the answer; set "check": true if unsure. For other items, "steps" is an empty array.
Reuse the topic (2 to 4 words) of the missed item each question targets. Write 6 NEW questions that test the same ideas in different words or with different numbers (not copies). "mc" has exactly 4 choices and "answer" is the exact text of the correct choice. "why" is one sentence a parent could say out loud. Set "source" to an empty string and "check" to false. Keep it at the child's grade level.`;
const MORE_ES_LIST = '\nParent-facing field to write in Spanish: "why".';

/* ---------- response schemas (Gemini structured output) ---------- */
const STR = { type: 'STRING' }, BOOL = { type: 'BOOLEAN' }, INT = { type: 'INTEGER' };
const arr = (items) => ({ type: 'ARRAY', items });
const obj = (properties, required) => ({ type: 'OBJECT', properties, required: required || Object.keys(properties) });
const QUIZ_ITEM = obj({ type: { type: 'STRING', enum: ['mc', 'short'] }, q: STR, choices: arr(STR), answer: STR, why: STR, source: STR, check: BOOL, topic: STR, steps: arr(STR) }, ['type', 'q', 'answer', 'why', 'topic']);
const SCHEMA_PACK = obj({
  title: STR, notes: STR,
  parentBrief: obj({ whatToKnow: arr(STR), explainItSimply: arr(obj({ concept: STR, say: STR, example: STR })), commonMistakes: arr(STR), howSchoolsTeachIt: STR }),
  taughtNow: arr(obj({ topic: STR, oldWay: STR, newWay: STR, tip: STR })),
  workedExamples: arr(obj({ topic: STR, problem: STR, steps: arr(obj({ write: STR, say: STR }, ['write'])), answer: STR, check: BOOL }, ['problem', 'steps', 'answer'])),
  flashcards: arr(obj({ front: STR, back: STR, hint: STR, source: STR, check: BOOL, topic: STR, steps: arr(STR) }, ['front', 'back', 'topic'])),
  studyGuide: arr(obj({ heading: STR, points: arr(STR) })),
  quiz: arr(QUIZ_ITEM),
  homework: obj({ summary: STR, items: arr(obj({ page: INT, num: STR, q: STR, childAnswer: STR, status: { type: 'STRING', enum: ['right', 'wrong', 'unsure'] }, rightAnswer: STR, whyWrong: STR, parentTip: STR, topic: STR, steps: arr(STR) }, ['q', 'childAnswer', 'status'])) }),
});
const SCHEMA_MORE = obj({ quiz: arr(QUIZ_ITEM) });

/* ---------- helpers ---------- */
function originList(env) { return (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean); }
function corsFor(request, env) {
  const h = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-RC-User, X-Device',
    'Access-Control-Max-Age': '86400',
  };
  const list = originList(env);
  const origin = request.headers.get('Origin') || '';
  if (!list.length) h['Access-Control-Allow-Origin'] = '*';
  else if (list.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}
function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: { 'Content-Type': 'application/json', ...cors } });
}
const num = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const okId = (s) => typeof s === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(s);
const BUSY = 'Kennari is very busy today. Please try again tomorrow.';
const SLOW = 'Too many requests from your network. Please wait a minute and try again.';

function extractJson(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('no_json');
  return JSON.parse(text.slice(a, b + 1));
}

// The AI sometimes puts the category on a spelling card ("Long a spelling word") instead of the word. Use the word from the page.
function fixLabelBack(back, source) {
  const b = String(back || ''), s = String(source || '').trim().replace(/^["'\u201c]+|["'\u201d.,!?]+$/g, '');
  if (s && s.split(/\s+/).length <= 3 && /\b(spelling|vocabulary|vocab|sight|word ?list|long [aeiou]|short [aeiou])\b.*\bwords?\b|\b(spelling|vocabulary|sight) words?\b/i.test(b) && b.toLowerCase().indexOf(s.toLowerCase()) < 0) return s;
  return b;
}
function cleanQuiz(list, cap) {
  const out = [];
  (Array.isArray(list) ? list : []).slice(0, cap).forEach((q) => {
    if (!q || !q.q) return;
    const type = q.type === 'mc' ? 'mc' : 'short';
    const item = { type, topic: clip(q.topic, 60), q: clip(q.q, 400), answer: clip(q.answer, 300), why: clip(q.why, 400), source: clip(q.source, 200), check: !!q.check, steps: cleanSteps(q.steps) };
    if (mathMismatch(item.q, item.answer)) item.check = true;
    if (type === 'mc') {
      const ch = [];
      (Array.isArray(q.choices) ? q.choices : []).map((c) => clip(c, 200)).filter(Boolean).forEach((c) => { if (!ch.includes(c)) ch.push(c); });
      if (ch.length < 2 || !ch.slice(0, 4).includes(item.answer)) item.type = 'short'; else item.choices = ch.slice(0, 4);
    }
    if (item.answer) out.push(item);
  });
  return out;
}

function cleanSteps(a) { return (Array.isArray(a) ? a : []).map((s) => clip(s, 200).trim()).filter(Boolean).slice(0, 8); }

/* ---------- arithmetic check ----------
 * When a question is a plain calculation (for example "What is 34 × 12?" or "1/2 + 1/4 = ?") and the answer is a plain number
 * or fraction, work it out here too. If the model's answer is wrong, the item is marked CHECK THIS for the parent. */
function calc(src) {
  const s = String(src).replace(/×|\u00d7/g, '*').replace(/÷/g, '/').replace(/[−–]/g, '-').replace(/(\d),(?=\d{3}\b)/g, '$1').trim();
  if (!s || !/^[\d\s+\-*/().^]+$/.test(s) || !/\d/.test(s)) return null;
  let i = 0;
  const peek = () => { while (s[i] === ' ') i++; return s[i]; };
  const number = () => { peek(); const m = /^\d+(\.\d+)?/.exec(s.slice(i)); if (!m) throw 0; i += m[0].length; return parseFloat(m[0]); };
  const atom = () => { const c = peek(); if (c === '(') { i++; const v = expr(); if (peek() !== ')') throw 0; i++; return v; } if (c === '-') { i++; return -atom(); } return number(); };
  const power = () => { let v = atom(); if (peek() === '^') { i++; v = Math.pow(v, power()); } return v; };
  const term = () => { let v = power(); for (;;) { const c = peek(); if (c === '*') { i++; v *= power(); } else if (c === '/') { i++; const d = power(); if (d === 0) throw 0; v /= d; } else return v; } };
  const expr = () => { let v = term(); for (;;) { const c = peek(); if (c === '+') { i++; v += term(); } else if (c === '-') { i++; v -= term(); } else return v; } };
  try { const v = expr(); return peek() === undefined && Number.isFinite(v) ? v : null; } catch (e) { return null; }
}
function answerValue(a) {
  const t = String(a).trim().replace(/\.$/, '');
  const mixed = /^(-?\d+)\s+(\d+)\/(\d+)$/.exec(t);
  if (mixed) return Math.sign(+mixed[1] || 1) * (Math.abs(+mixed[1]) + mixed[2] / mixed[3]);
  if (!/^[-\d\s.,/]+$/.test(t)) return null;
  return calc(t);
}
function mathMismatch(q, a) {
  const e = String(q).replace(/^\s*(what is|what's|solve|find|compute|calculate|evaluate|work out)\s*:?\s*/i, '').replace(/\?+\s*$/, '').replace(/=\s*\?*\s*$/, '').replace(/=\s*_+\s*$/, '').trim();
  const want = calc(e), got = answerValue(a);
  if (want == null || got == null) return false;
  return Math.abs(want - got) > 1e-6 * Math.max(1, Math.abs(want));
}

function cleanPack(raw) {
  const pb = raw.parentBrief || {};
  const strs = (a, n, m) => (Array.isArray(a) ? a : []).map((s) => clip(s, m)).filter(Boolean).slice(0, n);
  return {
    title: clip(raw.title || 'Study pack', 80),
    notes: clip(raw.notes, 500),
    parentBrief: {
      whatToKnow: strs(pb.whatToKnow, 8, 400),
      explainItSimply: (Array.isArray(pb.explainItSimply) ? pb.explainItSimply : []).slice(0, 10).map((e) => ({ concept: clip(e && e.concept, 100), say: clip(e && e.say, 500), example: clip(e && e.example, 300) })).filter((e) => e.concept && e.say),
      commonMistakes: strs(pb.commonMistakes, 8, 300),
      howSchoolsTeachIt: clip(pb.howSchoolsTeachIt, 500),
    },
    taughtNow: (Array.isArray(raw.taughtNow) ? raw.taughtNow : []).slice(0, 4).map((t) => ({ topic: clip(t && t.topic, 60), oldWay: clip(t && t.oldWay, 300), newWay: clip(t && t.newWay, 300), tip: clip(t && t.tip, 250) })).filter((t) => t.oldWay && t.newWay),
    workedExamples: (Array.isArray(raw.workedExamples) ? raw.workedExamples : []).slice(0, 8).map((x) => ({
      topic: clip(x && x.topic, 60), problem: clip(x && x.problem, 300), answer: clip(x && x.answer, 200),
      steps: (Array.isArray(x && x.steps) ? x.steps : []).slice(0, 8).map((st) => (typeof st === 'string' ? { write: clip(st, 200), say: '' } : { write: clip(st && st.write, 200), say: clip(st && st.say, 300) })).filter((st) => st.write),
      check: !!(x && x.check) || mathMismatch(x && x.problem, x && x.answer),
    })).filter((x) => x.problem && x.steps.length),
    flashcards: (Array.isArray(raw.flashcards) ? raw.flashcards : []).slice(0, 50).map((c) => ({ topic: clip(c && c.topic, 60), front: clip(c && c.front, 300), back: clip(fixLabelBack(c && c.back, c && c.source), 400), hint: clip(c && c.hint, 200), source: clip(c && c.source, 200), check: !!(c && c.check) || mathMismatch(c && c.front, c && c.back), steps: cleanSteps(c && c.steps) })).filter((c) => c.front && c.back),
    studyGuide: (Array.isArray(raw.studyGuide) ? raw.studyGuide : []).slice(0, 12).map((s) => ({ heading: clip(s && s.heading, 120), points: strs(s && s.points, 10, 300) })).filter((s) => s.heading && s.points.length),
    quiz: cleanQuiz(raw.quiz, 25),
    homework: cleanHomework(raw.homework),
  };
}

// Answers the child wrote on finished homework pages. Empty when no page had the child's own answers.
function cleanHomework(h) {
  const items = (Array.isArray(h && h.items) ? h.items : []).slice(0, 40).map((x) => ({
    page: Math.max(0, Math.min(MAX_IMAGES, num(x && x.page, 0))), num: clip(x && x.num, 20), q: clip(x && x.q, 250), childAnswer: clip(x && x.childAnswer, 200),
    status: ['right', 'wrong', 'unsure'].includes(x && x.status) ? x.status : 'unsure',
    rightAnswer: clip(x && x.rightAnswer, 250), whyWrong: clip(x && x.whyWrong, 300), parentTip: clip(x && x.parentTip, 250), topic: clip(x && x.topic, 60), steps: cleanSteps(x && x.steps),
  })).filter((x) => (x.q || x.childAnswer) && x.childAnswer.trim() !== '');
  return { summary: items.length ? clip(h && h.summary, 300) : '', items };
}

async function callModel(env, system, parts, schema) {
  const model = env.MODEL || 'gemini-3.5-flash-lite';
  const send = (withSchema) => {
    const gc = { responseMimeType: 'application/json', maxOutputTokens: 32000 };
    if (withSchema && schema) gc.responseSchema = schema;
    return fetch((env.GEMINI_BASE || 'https://generativelanguage.googleapis.com') + '/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts }], generationConfig: gc }),
    });
  };
  let r = await send(true);
  // If the model ever rejects the schema, fall back to plain JSON mode instead of failing every request.
  if (r.status === 400 && schema) { console.log('schema rejected, retrying without it:', (await r.text().catch(() => '')).slice(0, 300)); r = await send(false); }
  if (!r.ok) { const t = await r.text().catch(() => ''); throw new Error('model_' + r.status + ':' + t.slice(0, 200)); }
  const d = await r.json();
  const c = (d.candidates || [])[0];
  const um = d.usageMetadata || {};
  const usage = { in: um.promptTokenCount || 0, out: um.candidatesTokenCount || 0, think: um.thoughtsTokenCount || 0 };
  const fail = (m) => { const e = new Error(m); e.usage = usage; return e; };
  if (!c || !c.content) throw fail('blocked_or_empty');
  if (c.finishReason === 'MAX_TOKENS') throw fail('truncated');
  return { text: (c.content.parts || []).filter((p) => typeof p.text === 'string' && p.thought !== true).map((p) => p.text).join(''), usage };
}

async function usage(env, body) {
  const stub = env.USAGE.get(env.USAGE.idFromName('main'));
  const r = await stub.fetch('https://usage/op', { method: 'POST', body: JSON.stringify(body) });
  return r.json();
}

// One-way, daily-rotating hash of the caller's network address. The address itself is never stored.
async function ipKey(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const day = new Date().toISOString().slice(0, 10);
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('kennari|' + day + '|' + ip));
  return [...new Uint8Array(buf)].slice(0, 12).map((x) => x.toString(16).padStart(2, '0')).join('');
}

function limitMessage(u, fallback) {
  if (u.reason === 'busy') return BUSY;
  if (u.reason === 'slow') return SLOW;
  return fallback;
}


/* ---------- AI cost log: Gemini's own token counts for every call ---------- */
async function logAi(env, row) { try { await usage(env, { op: 'ailog', row: { ...row, t: Date.now(), model: env.MODEL || 'gemini-3.5-flash-lite' } }); } catch (e) {} }
const esc = (x) => String(x == null ? '' : x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
async function adminOk(env, url) {
  const k = url.searchParams.get('key') || '';
  if (!env.ADMIN_KEY || k.length !== env.ADMIN_KEY.length) return false;
  const h = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].join(',');
  return (await h(k)) === (await h(env.ADMIN_KEY));
}
function page(title, body) {
  return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + '</title><style>body{font:15px/1.45 system-ui,sans-serif;margin:16px;color:#1f2430;background:#f4f5f8}h1{font-size:20px}h2{font-size:16px;margin-top:24px}table{border-collapse:collapse;width:100%;background:#fff;font-size:13px}td,th{border:1px solid #dde;padding:6px 8px;text-align:right;vertical-align:top}th{background:#eef}td.l,th.l{text-align:left}.card{background:#fff;border:1px solid #dde;border-radius:10px;padding:10px 12px;margin:10px 0}.m{color:#6b6f7a;font-size:12px}pre{white-space:pre-wrap;margin:6px 0;font:13px/1.4 system-ui}</style><h1>' + esc(title) + '</h1>' + body, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
function statsPage(env, d) {
  const pin = parseFloat(env.PRICE_IN_PER_M || '0.30'), pout = parseFloat(env.PRICE_OUT_PER_M || '2.50');
  const cost = (i, o) => (i * pin + o * pout) / 1e6;
  const money = (x) => '$' + (x < 0.1 ? x.toFixed(4) : x.toFixed(2));
  const names = { pack: 'New pack', add: 'Add pages', more: 'More practice' };
  let h = '<p class="m">Prices used: $' + pin + ' per million input tokens, $' + pout + ' per million output and thinking tokens (set PRICE_IN_PER_M / PRICE_OUT_PER_M to change). Thinking tokens are billed as output. Failed calls are counted too, because Google still bills them.</p>';
  for (const [ym, kinds] of d.months) {
    h += '<h2>' + esc(ym) + '</h2><table><tr><th class="l">Kind</th><th>Calls</th><th>Failed</th><th>Avg pages</th><th>Avg input</th><th>Avg output</th><th>Avg thinking</th><th>Input per page</th><th>Avg cost</th><th>Cost per page</th><th>Total cost</th><th>Avg seconds</th></tr>';
    for (const [k, a] of Object.entries(kinds)) {
      const n = a.calls || 1, tot = cost(a.in, a.out + a.think);
      h += '<tr><td class="l">' + esc(names[k] || k) + '</td><td>' + a.calls + '</td><td>' + (a.fails || 0) + '</td><td>' + (a.pages / n).toFixed(1) + '</td><td>' + Math.round(a.in / n) + '</td><td>' + Math.round(a.out / n) + '</td><td>' + Math.round(a.think / n) + '</td><td>' + (a.pages ? Math.round(a.in / a.pages) : '-') + '</td><td>' + money(tot / n) + '</td><td>' + (a.pages ? money(tot / a.pages) : '-') + '</td><td>' + money(tot) + '</td><td>' + (a.ms / n / 1000).toFixed(1) + '</td></tr>';
    }
    h += '</table>';
  }
  h += '<h2>Last ' + d.recent.length + ' AI calls</h2><table><tr><th class="l">When (UTC)</th><th class="l">Kind</th><th>Pages</th><th>Input</th><th>Output</th><th>Thinking</th><th>Cost</th><th>Seconds</th><th class="l">Result</th></tr>';
  for (const r of d.recent) h += '<tr><td class="l">' + new Date(r.t).toISOString().slice(0, 16).replace('T', ' ') + '</td><td class="l">' + esc(names[r.kind] || r.kind) + (r.retry ? ' (shorter retry)' : '') + '</td><td>' + (r.pages || 0) + '</td><td>' + (r.in || 0) + '</td><td>' + (r.out || 0) + '</td><td>' + (r.think || 0) + '</td><td>' + money(cost(r.in || 0, (r.out || 0) + (r.think || 0))) + '</td><td>' + ((r.ms || 0) / 1000).toFixed(1) + '</td><td class="l">' + (r.ok ? 'ok' : esc(r.err || 'failed')) + '</td></tr>';
  return page('Kennari AI cost', h + '</table>');
}
function reportsPage(list) {
  const why = { wrong: 'Wrong answer', offensive: 'Offensive or not OK', mismatch: 'Not on the pages', other: 'Something else' };
  let h = '<p class="m">' + list.length + ' most recent reports (kept 180 days). No photos or names are ever sent.</p>';
  for (const r of list) h += '<div class="card"><b>' + esc(why[r.reason] || r.reason) + '</b> <span class="m">' + new Date(r.t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC · ' + esc(r.kind) + ' · ' + esc(r.subject) + ' · grade ' + esc(r.grade) + ' · ' + esc(r.pack) + '</span><pre>' + esc(r.item) + '</pre>' + (r.note ? '<div><b>Note:</b> ' + esc(r.note) + '</div>' : '') + '</div>';
  return page('Kennari reports', h || '<p>No reports yet.</p>');
}

/* ---------- subscriptions (RevenueCat) and the free trial ---------- */
const RC_ENTITLEMENT = 'kennari_pro';
const DAY_MS = 86400000;
const TRIAL_STARTS_PER_IP_PER_DAY = 20; // new trials per network address per day: stops a script making endless trials
const PAY = 'Your free trial has ended. Subscribe to keep scanning pages. Your packs stay open either way.';
const PAY_USED = 'You have used the free trial\'s scans. Subscribe to keep scanning. Your packs stay open either way.';
const okRc = (s) => typeof s === 'string' && /^[A-Za-z0-9:$_.@-]{8,100}$/.test(s);
function deviceIdFrom(request) { const d = (request.headers.get('X-Device') || '').trim().toLowerCase(); return /^[a-f0-9]{64}$/.test(d) ? d : ''; }

async function rcLookup(env, appUserId) {
  const res = await fetch((env.RC_BASE || 'https://api.revenuecat.com') + '/v1/subscribers/' + encodeURIComponent(appUserId), {
    headers: { Authorization: 'Bearer ' + env.REVENUECAT_SECRET, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error('revenuecat ' + res.status);
  const sub = ((await res.json()) || {}).subscriber;
  const ent = sub && sub.entitlements && sub.entitlements[RC_ENTITLEMENT];
  if (!ent) return { active: false };
  const exp = ent.expires_date ? Date.parse(ent.expires_date) : Infinity;
  if (!(exp > Date.now())) return { active: false };
  return { active: true, key: String(sub.original_app_user_id || appUserId), exp: Number.isFinite(exp) ? exp : 0 };
}
// Remembers RevenueCat's answer for a few minutes. If RevenueCat cannot be reached, a recent "active" answer still counts until it expires.
async function subscriberFor(env, id) {
  const now = Date.now();
  let cached = null;
  try { cached = (await usage(env, { op: 'rcget', id })).value; } catch (e) { cached = null; }
  if (cached && cached.active && now - cached.at < 300000 && (!cached.exp || cached.exp > now)) return cached; // only "subscribed" is remembered, so a new purchase counts at once
  let fresh;
  try { fresh = await rcLookup(env, id); } catch (e) {
    if (cached && cached.active && (!cached.exp || cached.exp > now)) return cached;
    throw e;
  }
  fresh.at = now;
  try { await usage(env, { op: 'rcput', id, value: fresh }); } catch (e) { /* best effort */ }
  return fresh;
}
function trialCfg(env) { return { days: num(env.TRIAL_DAYS, 3), packs: num(env.TRIAL_SCANS, 3), more: num(env.TRIAL_MORE, 5) }; }
// Starts (create) or looks up the free trial for this phone. Returns { start, endsAt, active }.
async function deviceTrial(env, dev, ip, create) {
  const r = await usage(env, { op: 'trial', dev, ip, create: !!create, perIp: TRIAL_STARTS_PER_IP_PER_DAY });
  const start = Number(r && r.start) || 0, endsAt = start ? start + trialCfg(env).days * DAY_MS : 0;
  return { start, endsAt, active: !!start && Date.now() < endsAt };
}
// Decides who is asking and which allowance applies. Returns
//   { ok: true, who, period, caps, plan }  where who/period pick the counters and caps.packs / caps.more are the limits, or
//   { ok: false, status, body }            to send straight back (402 = show the subscribe screen).
async function gate(request, env, b, ip, base, use) {
  const required = String(env.REQUIRE_SUB || '') === '1';
  const rc = (request.headers.get('X-RC-User') || '').trim(), dev = deviceIdFrom(request);
  let subErr = null;
  if (okRc(rc) && env.REVENUECAT_SECRET) {
    try {
      const s = await subscriberFor(env, rc);
      if (s.active) return { ok: true, plan: 'sub', who: 's:' + s.key, period: '', caps: { ...base, packs: num(env.SUB_PACKS_PER_MONTH, 40), more: num(env.SUB_MORE_PER_MONTH, 60) } };
    } catch (e) { subErr = e; console.log('revenuecat lookup failed', String(e && e.message)); }
  }
  let reason = '';
  if (dev) {
    let t = null;
    // The trial clock starts with the phone's first scan or practice set, not when the app is first opened.
    try { t = await deviceTrial(env, dev, ip, use !== false); } catch (e) { console.log('trial check failed', String(e && e.message)); }
    const c = trialCfg(env);
    if (t && t.active) return { ok: true, plan: 'trial', who: 't:' + dev, period: 'trial', caps: { ...base, packs: c.packs, more: c.more }, endsAt: t.endsAt };
    if (t && !t.start && use === false) return { ok: true, plan: 'trial', who: 't:' + dev, period: 'trial', caps: { ...base, packs: c.packs, more: c.more }, endsAt: 0, days: c.days };
    if (t && t.start) reason = 'trial_ended';
  }
  if (!required) return { ok: true, plan: 'free', who: b.installId, period: '', caps: base };
  if (subErr) return { ok: false, status: 503, body: { error: 'try_again', message: 'Could not check your subscription. Please try again in a minute.' } };
  return { ok: false, status: 402, body: { error: 'subscription_required', reason: reason || 'no_trial', message: PAY } };
}

/* ---------- routes ---------- */
export default {
  async fetch(request, env, ctx) {
    const cors = corsFor(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (request.method === 'GET' && path === '/health') return json({ ok: true, name: 'Kennari', keySet: !!env.GEMINI_API_KEY, model: env.MODEL || 'gemini-3.5-flash-lite', usageBinding: !!env.USAGE }, 200, cors);
      if (!env.USAGE) return json({ error: 'not_configured', message: 'USAGE binding missing.' }, 500, cors);

      // Private pages for the owner: open them in a browser with ?key=<the ADMIN_KEY secret>.
      if (request.method === 'GET' && (path === '/admin/stats' || path === '/admin/reports')) {
        if (!(await adminOk(env, url))) return new Response('Not found', { status: 404 });
        if (path === '/admin/stats') return statsPage(env, await usage(env, { op: 'aistats' }));
        return reportsPage((await usage(env, { op: 'reports' })).list || []);
      }
      // "Report a problem" from inside the app (Google Play requires this for AI-made content). No photos or names.
      if (request.method === 'POST' && path === '/report') {
        let rb; try { rb = JSON.parse(await request.text()); } catch (e) { rb = null; }
        if (!rb || !rb.item) return json({ error: 'bad_request', message: 'Nothing to report.' }, 400, cors);
        const reasons = ['wrong', 'offensive', 'mismatch', 'other'];
        const rec = { kind: clip(rb.kind, 10), reason: reasons.includes(rb.reason) ? rb.reason : 'other', item: clip(rb.item, 1500), note: clip(rb.note, 400), subject: clip(rb.subject, 60), grade: clip(rb.grade, 20), pack: clip(rb.pack, 80) };
        const r = await usage(env, { op: 'report', ip: await ipKey(request), rec });
        if (!r.ok) return json({ error: 'slow', message: 'Too many reports today. Please try again tomorrow.' }, 429, cors);
        return json({ ok: true }, 200, cors);
      }

      // Browsers on other websites cannot use this server. (Apps and scripts send no Origin; the IP limits cover those.)
      const origin = request.headers.get('Origin');
      const list = originList(env);
      if (origin && list.length && !list.includes(origin)) return json({ error: 'forbidden' }, 403, cors);

      const caps = {
        packs: num(env.FREE_PACKS_PER_MONTH, 5), more: num(env.MORE_PER_MONTH, 20),
        day: num(env.GLOBAL_DAILY_CAP, 400), ipMin: num(env.IP_PER_MINUTE, 6), ipDay: num(env.IP_PER_DAY, 60),
      };

      // What the app shows on the home screen: subscribed, free trial (days and scans left) or trial over.
      if (request.method === 'GET' && path === '/usage') {
        const id = url.searchParams.get('installId');
        if (!okId(id)) return json({ error: 'bad_install' }, 400, cors);
        const g = await gate(request, env, { installId: id }, await ipKey(request), caps, false);
        if (!g.ok) return json({ plan: 'none', reason: g.body.reason || '', required: true, packsLeft: 0, moreLeft: 0 }, 200, cors);
        const left = await usage(env, { op: 'peek', id: g.who, period: g.period, caps: g.caps });
        return json({ plan: g.plan, packsLeft: left.packsLeft, moreLeft: left.moreLeft, packsCap: g.caps.packs, endsAt: g.endsAt || 0, trialDays: g.days || trialCfg(env).days, now: Date.now() }, 200, cors);
      }

      // A pack that finished after the app was closed or lost connection.
      if (request.method === 'GET' && path === '/result') {
        const id = url.searchParams.get('installId'), rid = url.searchParams.get('requestId');
        if (!okId(id) || !okId(rid)) return json({ error: 'bad_request' }, 400, cors);
        const r = await usage(env, { op: 'getResult', id, rid });
        return json(r, 200, cors);
      }

      if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
      const rawBody = await request.text();
      if (rawBody.length > MAX_BODY) return json({ error: 'too_big', message: 'Those photos are too large. Try fewer pages.' }, 413, cors);
      let b;
      try { b = JSON.parse(rawBody); } catch (e) { return json({ error: 'bad_request', message: 'Something went wrong. Try again.' }, 400, cors); }
      if (!b || !okId(b.installId)) return json({ error: 'bad_install' }, 400, cors);
      if (!env.GEMINI_API_KEY) return json({ error: 'not_configured', message: 'Server key missing.' }, 500, cors);
      const es = b.lang === 'es';
      const subject = clip(b.subject, 60), grade = clip(b.grade, 20);
      const ip = await ipKey(request);
      let G = null; // set by the gate before anything is counted
      const take = (kind) => usage(env, { op: 'take', kind, id: G.who, period: G.period, ip, caps: G.caps });
      const refund = (kind) => usage(env, { op: 'refund', kind, id: G.who, period: G.period, ip });
      const limitText = (kind) => G.plan === 'sub' ? (kind === 'more' ? 'You have used this month\'s ' + G.caps.more + ' practice sets. They start again on the 1st.' : 'You have used this month\'s ' + G.caps.packs + ' scans. They start again on the 1st.')
        : G.plan === 'trial' ? PAY_USED : (kind === 'more' ? 'You have used this month\'s extra practice sets.' : 'You have used this month\'s scans.');
      // Trial used up: answer 402 so the app opens the subscribe screen.
      const limitReply = (u, kind) => (G.plan === 'trial' && u.reason === 'limit')
        ? json({ error: 'subscription_required', reason: 'trial_used', message: PAY_USED }, 402, cors)
        : json({ error: u.reason, message: limitMessage(u, limitText(kind)), left: u.left }, 429, cors);

      if (path === '/generate') {
        const imgs = Array.isArray(b.images) ? b.images : [];
        if (!imgs.length || imgs.length > MAX_IMAGES) return json({ error: 'bad_images', message: 'Add 1 to ' + MAX_IMAGES + ' pages.' }, 400, cors);
        const mimes = imgs.map((x, i) => { const m = Array.isArray(b.mimes) ? String(b.mimes[i] || '') : ''; return OK_MIME.includes(m) ? m : 'image/jpeg'; });
        if (imgs.some((s, i) => typeof s !== 'string' || s.length > (/hei/.test(mimes[i]) ? MAX_HEIC_CHARS : MAX_IMAGE_CHARS))) return json({ error: 'too_big', message: 'A photo is too large.' }, 413, cors);
        if (imgs.reduce((n, s) => n + s.length, 0) > MAX_TOTAL_IMAGE_CHARS) return json({ error: 'too_big', message: 'Those photos are too large together. Try fewer pages.' }, 413, cors);
        const isMath = /math/i.test(subject);
        const rid = okId(b.requestId) ? b.requestId : null;
        if (rid) {
          const prev = await usage(env, { op: 'getResult', id: b.installId, rid });
          if (prev.state === 'done') return json({ pack: prev.pack, left: prev.left, recovered: true }, 200, cors);
          if (prev.state === 'working') return json({ working: true }, 202, cors);
        }
        G = await gate(request, env, b, ip, caps, true);
        if (!G.ok) return json(G.body, G.status, cors);
        const u = await take('pack');
        if (!u.ok) return limitReply(u, 'pack');
        const content = [];
        imgs.forEach((data, i) => { content.push({ text: 'Page ' + (i + 1) + ':' }); content.push({ inlineData: { mimeType: mimes[i], data } }); });
        let ask = 'Subject: ' + (subject || 'not given') + '. Grade: ' + (grade || 'not given') + '. Test topic note from the parent: ' + clip(b.note, 200) + '.';
        if (b.mode === 'add') {
          // New pages for a pack the parent already has: only make material for these pages, and do not repeat what is there.
          const ex = b.existing || {};
          const topics = (Array.isArray(ex.topics) ? ex.topics : []).slice(0, 12).map((t) => clip(t, 60)).filter(Boolean);
          const have = (Array.isArray(ex.items) ? ex.items : []).slice(0, 80).map((t) => clip(t, 120)).filter(Boolean);
          ask += '\nThese pages are being ADDED to a study pack the parent already has, titled "' + clip(ex.title, 80) + '".'
            + ' Topics already in the pack: ' + (topics.length ? topics.join('; ') : 'none') + '. Reuse those topic names when the new material fits them.'
            + ' Make flashcards, quiz questions, worked examples and study guide sections only about what is on these new pages, and do not repeat anything already in the pack.'
            + (have.length ? '\nAlready in the pack:\n- ' + have.join('\n- ') : '')
            + '\nBuild the JSON for the new material now.';
        } else ask += ' Build the study pack JSON now.';
        content.push({ text: ask });
        if (rid) await usage(env, { op: 'putResult', id: b.installId, rid, data: { state: 'working' } });

        // Runs under waitUntil so the pack still finishes (and is saved for pickup) if the phone disconnects.
        const job = (async () => {
          let pack;
          try {
            const sys = SYSTEM + (isMath ? MATH_RULES : '') + (es ? LANG_ES + SYSTEM_ES_LIST + ' Keep problems, steps and answers in the language of the pages; write workedExamples "say" in Spanish.' : '');
            const kind = b.mode === 'add' ? 'add' : 'pack';
            const once = async (extra) => {
              const t0 = Date.now();
              try {
                const r = await callModel(env, sys + (extra || ''), content, SCHEMA_PACK);
                const out = cleanPack(extractJson(r.text));
                await logAi(env, { kind, pages: imgs.length, ...r.usage, ms: Date.now() - t0, ok: 1, retry: extra ? 1 : 0 });
                return out;
              } catch (e) {
                await logAi(env, { kind, pages: imgs.length, ...(e.usage || {}), ms: Date.now() - t0, ok: 0, retry: extra ? 1 : 0, err: String(e && e.message).slice(0, 40) });
                throw e;
              }
            };
            try { pack = await once(); }
            catch (e) { if (e && (e.message === 'truncated' || e.message === 'no_json' || e instanceof SyntaxError)) pack = await once(COMPACT); else throw e; }
          } catch (e) {
            console.log('generate failed', String(e && e.message));
            await refund('pack');
            const out = { status: 502, body: { error: 'generation_failed', message: 'Could not build the pack from those photos. You were not charged. Try clearer, well-lit pages.' } };
            if (rid) await usage(env, { op: 'putResult', id: b.installId, rid, data: { state: 'failed', message: out.body.message } });
            return out;
          }
          if (!pack.flashcards.length && !pack.quiz.length && !pack.homework.items.length) {
            await refund('pack');
            const out = { status: 422, body: { error: 'unreadable', message: pack.notes || 'The pages were too hard to read. Try again in better light, one page at a time.' } };
            if (rid) await usage(env, { op: 'putResult', id: b.installId, rid, data: { state: 'failed', message: out.body.message } });
            return out;
          }
          const left = (await usage(env, { op: 'peek', id: G.who, period: G.period, caps: G.caps })).packsLeft;
          if (rid) await usage(env, { op: 'putResult', id: b.installId, rid, data: { state: 'done', pack, left } });
          return { status: 200, body: { pack, left } };
        })();
        if (ctx && ctx.waitUntil) ctx.waitUntil(job);
        const out = await job;
        return json(out.body, out.status, cors);
      }

      if (path === '/more') {
        const weak = (Array.isArray(b.weak) ? b.weak : []).slice(0, 12).map((w) => clip(w, 300)).filter(Boolean);
        if (!weak.length) return json({ error: 'bad_request', message: 'Nothing to practice yet.' }, 400, cors);
        G = await gate(request, env, b, ip, caps, true);
        if (!G.ok) return json(G.body, G.status, cors);
        const u = await take('more');
        if (!u.ok) return limitReply(u, 'more');
        try {
          const t0 = Date.now();
          let r;
          try { r = await callModel(env, SYSTEM_MORE + (es ? LANG_ES + MORE_ES_LIST : ''), [{ text: 'Subject: ' + (subject || 'not given') + '. Grade: ' + (grade || 'not given') + '. Missed items:\n- ' + weak.join('\n- ') }], SCHEMA_MORE); } catch (e) { await logAi(env, { kind: 'more', pages: 0, ...(e.usage || {}), ms: Date.now() - t0, ok: 0, err: String(e && e.message).slice(0, 40) }); throw e; }
          await logAi(env, { kind: 'more', pages: 0, ...r.usage, ms: Date.now() - t0, ok: 1 });
          const quiz = cleanQuiz(extractJson(r.text).quiz, 8);
          if (!quiz.length) throw new Error('empty');
          return json({ quiz }, 200, cors);
        } catch (e) {
          console.log('more failed', String(e && e.message));
          await refund('more');
          return json({ error: 'generation_failed', message: 'Could not make more practice right now. Try again in a moment.' }, 502, cors);
        }
      }
      return json({ error: 'not_found' }, 404, cors);
    } catch (e) {
      console.log('server error', String(e && e.stack || e));
      return json({ error: 'server_error', message: 'Something went wrong. Try again.' }, 500, cors);
    }
  },
};

/* ---------- Durable Object: counts usage so one install cannot run up the bill ---------- */
// Keys (the date is always the last part, so old keys can be cleaned up):
//   p|m:<installId>:<YYYY-MM>      monthly use per install (kept 13 months; old g: and t: keys from
//                                  homework checks and teach-back are still swept)
//   d:<YYYY-MM-DD>                 whole-service calls per day (kept 2 days)
//   i:<ipHash>:<YYYY-MM-DD>        calls per hashed network address per day (kept 2 days)
//   n:<ipHash>:<YYYY-MM-DDTHH:MM>  calls per hashed network address per minute (kept 1 hour)
//   r:<requestId>                  a finished pack waiting to be picked up (kept 20 minutes)
export class Usage {
  constructor(state) { this.state = state; }

  async ensureAlarm() {
    const a = await this.state.storage.getAlarm();
    if (a == null) await this.state.storage.setAlarm(Date.now() + 60 * 60 * 1000);
  }

  async alarm() {
    const st = this.state.storage, now = new Date();
    const month13 = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 13, 1)).toISOString().slice(0, 7);
    const day2 = new Date(now.getTime() - 2 * 86400000).toISOString().slice(0, 10);
    const hour1 = new Date(now.getTime() - 3600000).toISOString().slice(0, 16);
    const rules = [
      ['p:', (k) => k.split(':').pop() < month13], ['m:', (k) => k.split(':').pop() < month13],
      ['g:', (k) => k.split(':').pop() < month13], ['t:', (k) => k.split(':').pop() < month13],
      ['d:', (k) => k.slice(2) < day2], ['i:', (k) => k.split(':').pop() < day2],
      ['rq:', (k) => k.split(':').pop() < day2], ['st:', (k) => k.split(':')[1] < month13],
      ['rep:', (k) => Number(k.split(':')[1]) < now.getTime() - 180 * 86400000],
      ['n:', (k) => k.slice(k.indexOf(':', 2) + 1) < hour1],
      ['ti:', (k) => k.split(':').pop() < day2],
    ];
    for (const [prefix, old] of rules) await this.sweep(prefix, (k) => old(k));
    await this.sweep('r:', (k, v) => !v || !v.t || now.getTime() - v.t > RESULT_KEEP_MS, true);
    await this.sweep('rc:', (k, v) => !v || !v.at || now.getTime() - v.at > 86400000, true);
    await st.setAlarm(Date.now() + 60 * 60 * 1000);
  }

  async sweep(prefix, isOld, needValue) {
    const st = this.state.storage;
    let start;
    for (;;) {
      const page = await st.list({ prefix, limit: 500, startAfter: start });
      if (!page.size) break;
      const dead = [];
      for (const [k, v] of page) { start = k; if (isOld(k, needValue ? v : undefined)) dead.push(k); }
      for (let i = 0; i < dead.length; i += 128) await st.delete(dead.slice(i, i + 128));
      if (page.size < 500) break;
    }
  }

  async fetch(request) {
    const b = await request.json();
    const st = this.state.storage;
    const out = (o) => new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json' } });
    if (b.op === 'ailog') {
      const r = b.row || {}, ym = new Date().toISOString().slice(0, 7), k = 'st:' + ym + ':' + String(r.kind || 'other');
      const a = (await st.get(k)) || { calls: 0, fails: 0, pages: 0, in: 0, out: 0, think: 0, ms: 0 };
      a.calls++; if (!r.ok) a.fails++; a.pages += r.pages || 0; a.in += r.in || 0; a.out += r.out || 0; a.think += r.think || 0; a.ms += r.ms || 0;
      await st.put(k, a);
      const recent = (await st.get('airecent')) || []; recent.unshift(r); await st.put('airecent', recent.slice(0, 100));
      await this.ensureAlarm();
      return out({ ok: true });
    }
    if (b.op === 'aistats') {
      const months = new Map();
      for (const [k, v] of await st.list({ prefix: 'st:', reverse: true, limit: 200 })) { const [, ym, kind] = k.split(':'); if (!months.has(ym)) months.set(ym, {}); months.get(ym)[kind] = v; }
      return out({ months: [...months.entries()], recent: (await st.get('airecent')) || [] });
    }
    if (b.op === 'report') {
      const ymd0 = new Date().toISOString().slice(0, 10), qk = 'rq:' + b.ip + ':' + ymd0, n = (await st.get(qk)) || 0;
      if (n >= 30) return out({ ok: false });
      await st.put(qk, n + 1);
      await st.put('rep:' + String(Date.now()).padStart(14, '0') + ':' + Math.random().toString(36).slice(2, 8), { ...b.rec, t: Date.now() });
      await this.ensureAlarm();
      return out({ ok: true });
    }
    if (b.op === 'reports') {
      const list = []; for (const [, v] of await st.list({ prefix: 'rep:', reverse: true, limit: 300 })) list.push(v);
      return out({ list });
    }

    // Free trial start per phone (hashed id). Kept so a reinstall does not start a new trial.
    if (b.op === 'trial') {
      const tk = 'ts:' + b.dev;
      let start = (await st.get(tk)) || 0;
      if (!start && b.create) {
        const day = new Date().toISOString().slice(0, 10), ik = 'ti:' + (b.ip || 'x') + ':' + day, n = (await st.get(ik)) || 0;
        if (n < (b.perIp || 20)) { start = Date.now(); await st.put(tk, start); await st.put(ik, n + 1); await this.ensureAlarm(); }
      }
      return out({ start });
    }
    if (b.op === 'rcget') { const v = await st.get('rc:' + b.id); return out({ value: v || null }); }
    if (b.op === 'rcput') { await st.put('rc:' + b.id, b.value); await this.ensureAlarm(); return out({ ok: true }); }

    if (b.op === 'putResult') {
      await st.put('r:' + b.rid, { id: b.id, t: Date.now(), ...b.data });
      await this.ensureAlarm();
      return out({ ok: true });
    }
    if (b.op === 'getResult') {
      const v = await st.get('r:' + b.rid);
      if (!v || v.id !== b.id || Date.now() - v.t > RESULT_KEEP_MS) return out({ state: 'none' });
      if (v.state === 'working' && Date.now() - v.t > 3 * 60 * 1000) return out({ state: 'none' });
      return out({ state: v.state, pack: v.pack, left: v.left, message: v.message });
    }

    const now = new Date();
    const ym = now.toISOString().slice(0, 7), ymd = now.toISOString().slice(0, 10), ymdhm = now.toISOString().slice(0, 16);
    const PFX = { pack: 'p', more: 'm' }, CAP = { pack: 'packs', more: 'more' };
    // period "trial" = one allowance for the whole trial; otherwise the counts start again each month.
    const key = (k) => PFX[k] + ':' + b.id + ':' + (b.period || ym), kDay = 'd:' + ymd;
    const kIpDay = b.ip ? 'i:' + b.ip + ':' + ymd : null, kIpMin = b.ip ? 'n:' + b.ip + ':' + ymdhm : null;
    const caps = b.caps || {};
    const used = {};
    for (const k of Object.keys(PFX)) used[k] = (await st.get(key(k))) || 0;
    const d = (await st.get(kDay)) || 0;
    const left = () => ({ packsLeft: Math.max(0, caps.packs - used.pack), moreLeft: Math.max(0, caps.more - used.more) });
    if (b.op === 'peek') return out({ ok: true, ...left() });
    if (b.op === 'take') {
      if (!PFX[b.kind]) return out({ ok: false, reason: 'bad_kind' });
      if (d >= caps.day) return out({ ok: false, reason: 'busy', left: left() });
      const ipD = kIpDay ? (await st.get(kIpDay)) || 0 : 0, ipM = kIpMin ? (await st.get(kIpMin)) || 0 : 0;
      if (kIpMin && caps.ipMin && ipM >= caps.ipMin) return out({ ok: false, reason: 'slow', left: left() });
      if (kIpDay && caps.ipDay && ipD >= caps.ipDay) return out({ ok: false, reason: 'busy', left: left() });
      if (used[b.kind] >= caps[CAP[b.kind]]) return out({ ok: false, reason: 'limit', left: left() });
      await st.put(key(b.kind), used[b.kind] + 1);
      await st.put(kDay, d + 1);
      if (kIpDay) await st.put(kIpDay, ipD + 1);
      if (kIpMin) await st.put(kIpMin, ipM + 1);
      await this.ensureAlarm();
      return out({ ok: true });
    }
    if (b.op === 'refund') {
      if (PFX[b.kind] && used[b.kind] > 0) await st.put(key(b.kind), used[b.kind] - 1);
      if (d > 0) await st.put(kDay, d - 1);
      if (kIpDay) { const ipD = (await st.get(kIpDay)) || 0; if (ipD > 0) await st.put(kIpDay, ipD - 1); }
      return out({ ok: true });
    }
    return out({ ok: false });
  }
}
