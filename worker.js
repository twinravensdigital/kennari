/**
 * Kennari backend (Cloudflare Worker + one small Durable Object for usage counting)
 *
 * The phone sends photos of workbook / textbook pages. This worker holds the AI key (it never ships inside the app),
 * asks the model for a study pack, and returns clean JSON. Nothing about the child is collected and no photos are stored.
 *
 * Secrets / variables
 *   GEMINI_API_KEY      secret. wrangler secret put GEMINI_API_KEY (same Google billing as your other apps)
 *   MODEL               var (optional). Defaults to gemini-3.5-flash-lite (cheapest). Try gemini-3.5-flash for higher quality.
 *   FREE_PACKS_PER_MONTH var (optional). Default 5.
 *   MORE_PER_MONTH      var (optional). "More like these" practice requests per install per month. Default 20.
 *   GRADE_PER_MONTH     var (optional). Homework photo checks per install per month. Default 15.
 *   TEACH_PER_MONTH     var (optional). Teach-back checks per install per month. Default 60.
 *   GLOBAL_DAILY_CAP    var (optional). Hard stop for the whole service per day, so a bug or abuse cannot run up a bill. Default 400.
 *   IP_PER_MINUTE       var (optional). AI calls per network address per minute. Default 6.
 *   IP_PER_DAY          var (optional). AI calls per network address per day. Default 60. Stops one person from
 *                       using up the global cap by making up new install IDs. Addresses are never stored, only a
 *                       one-way hash that changes every day.
 *   GEMINI_BASE         var (optional, testing only). Points the worker at a fake Gemini server for local tests.
 *   ALLOWED_ORIGINS     var (optional). Comma separated. Browser requests from any other website are refused.
 *                       The Android app uses https://localhost. Leave empty to allow every origin.
 */

const MAX_BODY = 6_000_000;
const MAX_IMAGES = 6;
const MAX_IMAGE_CHARS = 1_800_000;
const RESULT_KEEP_MS = 20 * 60 * 1000; // finished packs are kept 20 minutes so a closed app can pick them up

const LANG_ES = '\nLANGUAGE: The parent reads Spanish. Write every parent-facing explanation in Spanish (see the list below). Keep anything the child will be tested on (questions, answers, choices, flashcards, study guide) in the language of the pages, because the child is tested in that language.';

const SYSTEM = `You help parents help their child study for a school test. You receive photos of workbook or textbook pages.
Return ONLY one JSON object, no markdown fences, no commentary. Rules:
- Use ONLY what is on the pages. Do not add outside facts. If a page is blurry or cut off, say so in "notes" and mark affected items "check": true instead of guessing.
- Write for a busy parent who may not remember the subject, and for the child's grade level.
- Every flashcard and quiz question needs "source": a short exact snippet (max 20 words) copied from the page that supports it. If you cannot find one, set "check": true.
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
 "flashcards": [{"front":"","back":"","hint":"","source":"","check":false,"topic":""}],
 "studyGuide": [{"heading":"","points":["",""]}],
 "quiz": [{"type":"mc","q":"","choices":["","","",""],"answer":"","why":"","source":"","check":false,"topic":""}]
}
"taughtNow": include an entry only when the method shown on the pages clearly differs from the traditional method (for example number lines, area models, making ten, or sounding out vs memorizing). Base "newWay" on what the pages actually show. Up to 4 entries, or an empty array if the methods are traditional.
Aim for 12 to 25 flashcards, 4 to 8 study guide sections, and 8 to 12 quiz questions, scaled to how much material there is.`;
const SYSTEM_ES_LIST = '\nParent-facing fields to write in Spanish: notes, every field of parentBrief, every field of taughtNow, and quiz "why". Topic names stay in the language of the pages.';

const SYSTEM_MORE = `You write extra practice questions for a child, aimed at things they got wrong. You receive the questions or cards they missed.
Return ONLY one JSON object: {"quiz":[{"type":"mc","q":"","choices":["","","",""],"answer":"","why":"","source":"","check":false,"topic":""}]}
Reuse the topic (2 to 4 words) of the missed item each question targets. Write 6 NEW questions that test the same ideas in different words or with different numbers (not copies). "mc" has exactly 4 choices and "answer" is the exact text of the correct choice. "why" is one sentence a parent could say out loud. Set "source" to an empty string and "check" to false. Keep it at the child's grade level.`;
const MORE_ES_LIST = '\nParent-facing field to write in Spanish: "why".';

const SYSTEM_GRADE = `You check a child's finished homework for a parent. You receive photos of a completed worksheet (the child's handwriting is on it) and, when available, reference notes from the child's study pack.
Return ONLY one JSON object: {"summary":"one friendly sentence for the parent","items":[{"num":"question number or label","q":"the question, shortened","childAnswer":"what the child wrote","status":"right|wrong|unsure","rightAnswer":"","whyWrong":"one plain sentence a parent could say out loud","parentTip":"one short tip for explaining it","topic":"2 to 4 word topic"}]}
Rules:
- Only grade answers the child actually wrote. If a question is blank, skip it. If handwriting is hard to read or you are not confident of the correct answer, use status "unsure" and say why in "whyWrong". Never guess.
- Prefer the reference notes. Otherwise use standard school knowledge for the grade level.
- For "right" items leave rightAnswer, whyWrong and parentTip empty strings.
- Be kind and accurate. Do not mark an answer wrong for neatness or spelling unless the worksheet is a spelling test.
- Never copy the child's name or any other personal detail from the page into any field.
- Up to 40 items.`;
const GRADE_ES_LIST = '\nParent-facing fields to write in Spanish: summary, whyWrong, parentTip. Keep q, childAnswer and rightAnswer in the language of the worksheet.';

const SYSTEM_TEACH = `You check how well a child explained an idea in their own words. A parent typed or dictated what the child said, so it may contain speech-to-text mistakes. You receive the idea, a reference of what a good explanation includes, and the child's words.
Return ONLY one JSON object: {"score":0,"gotRight":["short phrases the child said correctly"],"missing":["key ideas left out or wrong, short phrases"],"feedback":"one or two warm sentences the parent can say to the child","tryAsking":"one follow-up question to ask next"}
Scoring: 3 = all key ideas, 2 = most, 1 = some, 0 = none or off topic. Judge ideas, not wording, grammar or length. Child-friendly simplicity is good. Never be harsh. Up to 4 items in each list.`;
const TEACH_ES_LIST = '\nWrite gotRight, missing, feedback and tryAsking in Spanish.';

/* ---------- response schemas (Gemini structured output) ---------- */
const STR = { type: 'STRING' }, BOOL = { type: 'BOOLEAN' }, INT = { type: 'INTEGER' };
const arr = (items) => ({ type: 'ARRAY', items });
const obj = (properties, required) => ({ type: 'OBJECT', properties, required: required || Object.keys(properties) });
const QUIZ_ITEM = obj({ type: { type: 'STRING', enum: ['mc', 'short'] }, q: STR, choices: arr(STR), answer: STR, why: STR, source: STR, check: BOOL, topic: STR }, ['type', 'q', 'answer', 'why', 'topic']);
const SCHEMA_PACK = obj({
  title: STR, notes: STR,
  parentBrief: obj({ whatToKnow: arr(STR), explainItSimply: arr(obj({ concept: STR, say: STR, example: STR })), commonMistakes: arr(STR), howSchoolsTeachIt: STR }),
  taughtNow: arr(obj({ topic: STR, oldWay: STR, newWay: STR, tip: STR })),
  flashcards: arr(obj({ front: STR, back: STR, hint: STR, source: STR, check: BOOL, topic: STR }, ['front', 'back', 'topic'])),
  studyGuide: arr(obj({ heading: STR, points: arr(STR) })),
  quiz: arr(QUIZ_ITEM),
});
const SCHEMA_MORE = obj({ quiz: arr(QUIZ_ITEM) });
const SCHEMA_GRADE = obj({ summary: STR, items: arr(obj({ num: STR, q: STR, childAnswer: STR, status: { type: 'STRING', enum: ['right', 'wrong', 'unsure'] }, rightAnswer: STR, whyWrong: STR, parentTip: STR, topic: STR }, ['q', 'childAnswer', 'status'])) });
const SCHEMA_TEACH = obj({ score: INT, gotRight: arr(STR), missing: arr(STR), feedback: STR, tryAsking: STR });

/* ---------- helpers ---------- */
function originList(env) { return (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean); }
function corsFor(request, env) {
  const h = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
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

function cleanQuiz(list, cap) {
  const out = [];
  (Array.isArray(list) ? list : []).slice(0, cap).forEach((q) => {
    if (!q || !q.q) return;
    const type = q.type === 'mc' ? 'mc' : 'short';
    const item = { type, topic: clip(q.topic, 60), q: clip(q.q, 400), answer: clip(q.answer, 300), why: clip(q.why, 400), source: clip(q.source, 200), check: !!q.check };
    if (type === 'mc') {
      const ch = [];
      (Array.isArray(q.choices) ? q.choices : []).map((c) => clip(c, 200)).filter(Boolean).forEach((c) => { if (!ch.includes(c)) ch.push(c); });
      if (ch.length < 2 || !ch.slice(0, 4).includes(item.answer)) item.type = 'short'; else item.choices = ch.slice(0, 4);
    }
    if (item.answer) out.push(item);
  });
  return out;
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
    flashcards: (Array.isArray(raw.flashcards) ? raw.flashcards : []).slice(0, 40).map((c) => ({ topic: clip(c && c.topic, 60), front: clip(c && c.front, 300), back: clip(c && c.back, 400), hint: clip(c && c.hint, 200), source: clip(c && c.source, 200), check: !!(c && c.check) })).filter((c) => c.front && c.back),
    studyGuide: (Array.isArray(raw.studyGuide) ? raw.studyGuide : []).slice(0, 12).map((s) => ({ heading: clip(s && s.heading, 120), points: strs(s && s.points, 10, 300) })).filter((s) => s.heading && s.points.length),
    quiz: cleanQuiz(raw.quiz, 15),
  };
}

async function callModel(env, system, parts, schema) {
  const model = env.MODEL || 'gemini-3.5-flash-lite';
  const send = (withSchema) => {
    const gc = { responseMimeType: 'application/json', maxOutputTokens: 12000 };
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
  if (!c || !c.content) throw new Error('blocked_or_empty');
  return (c.content.parts || []).filter((p) => typeof p.text === 'string' && p.thought !== true).map((p) => p.text).join('');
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

      // Browsers on other websites cannot use this server. (Apps and scripts send no Origin; the IP limits cover those.)
      const origin = request.headers.get('Origin');
      const list = originList(env);
      if (origin && list.length && !list.includes(origin)) return json({ error: 'forbidden' }, 403, cors);

      const caps = {
        packs: num(env.FREE_PACKS_PER_MONTH, 5), more: num(env.MORE_PER_MONTH, 20), grade: num(env.GRADE_PER_MONTH, 15), teach: num(env.TEACH_PER_MONTH, 60),
        day: num(env.GLOBAL_DAILY_CAP, 400), ipMin: num(env.IP_PER_MINUTE, 6), ipDay: num(env.IP_PER_DAY, 60),
      };

      if (request.method === 'GET' && path === '/usage') {
        const id = url.searchParams.get('installId');
        if (!okId(id)) return json({ error: 'bad_install' }, 400, cors);
        return json(await usage(env, { op: 'peek', id, caps }), 200, cors);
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
      const take = (kind) => usage(env, { op: 'take', kind, id: b.installId, ip, caps });
      const refund = (kind) => usage(env, { op: 'refund', kind, id: b.installId, ip });

      if (path === '/teach') {
        const said = clip(b.transcript, 1500).trim(), idea = clip(b.concept, 150), ref = clip(b.reference, 1800);
        if (said.length < 3 || !idea) return json({ error: 'bad_request', message: 'Type or say what your child explained first.' }, 400, cors);
        const u = await take('teach');
        if (!u.ok) return json({ error: u.reason, message: limitMessage(u, 'You have used this month\'s teach-back checks.') }, 429, cors);
        try {
          const text = await callModel(env, SYSTEM_TEACH + (es ? LANG_ES + TEACH_ES_LIST : ''), [{ text: 'Grade: ' + (clip(b.grade, 20) || 'not given') + '. Idea: ' + idea + '.\nReference for a good explanation:\n' + ref + '\nChild said:\n' + said }], SCHEMA_TEACH);
          const r = extractJson(text);
          const list = (a) => (Array.isArray(a) ? a : []).map((x) => clip(x, 160)).filter(Boolean).slice(0, 4);
          return json({ score: Math.max(0, Math.min(3, num(r.score, 0))), gotRight: list(r.gotRight), missing: list(r.missing), feedback: clip(r.feedback, 400), tryAsking: clip(r.tryAsking, 250) }, 200, cors);
        } catch (e) {
          console.log('teach failed', String(e && e.message));
          await refund('teach');
          return json({ error: 'generation_failed', message: 'Could not check that right now. Try again in a moment.' }, 502, cors);
        }
      }

      if (path === '/generate') {
        const imgs = Array.isArray(b.images) ? b.images : [];
        if (!imgs.length || imgs.length > MAX_IMAGES) return json({ error: 'bad_images', message: 'Add 1 to ' + MAX_IMAGES + ' pages.' }, 400, cors);
        if (imgs.some((s) => typeof s !== 'string' || s.length > MAX_IMAGE_CHARS)) return json({ error: 'too_big', message: 'A photo is too large.' }, 413, cors);
        const rid = okId(b.requestId) ? b.requestId : null;
        if (rid) {
          const prev = await usage(env, { op: 'getResult', id: b.installId, rid });
          if (prev.state === 'done') return json({ pack: prev.pack, left: prev.left, recovered: true }, 200, cors);
          if (prev.state === 'working') return json({ working: true }, 202, cors);
        }
        const u = await take('pack');
        if (!u.ok) return json({ error: u.reason, message: limitMessage(u, 'You have used this month\'s free packs.'), left: u.left }, 429, cors);
        const content = [];
        imgs.forEach((data, i) => { content.push({ text: 'Page ' + (i + 1) + ':' }); content.push({ inlineData: { mimeType: 'image/jpeg', data } }); });
        content.push({ text: 'Subject: ' + (subject || 'not given') + '. Grade: ' + (grade || 'not given') + '. Test topic note from the parent: ' + clip(b.note, 200) + '. Build the study pack JSON now.' });
        if (rid) await usage(env, { op: 'putResult', id: b.installId, rid, data: { state: 'working' } });

        // Runs under waitUntil so the pack still finishes (and is saved for pickup) if the phone disconnects.
        const job = (async () => {
          let pack;
          try {
            pack = cleanPack(extractJson(await callModel(env, SYSTEM + (es ? LANG_ES + SYSTEM_ES_LIST : ''), content, SCHEMA_PACK)));
          } catch (e) {
            console.log('generate failed', String(e && e.message));
            await refund('pack');
            const out = { status: 502, body: { error: 'generation_failed', message: 'Could not build the pack from those photos. You were not charged. Try clearer, well-lit pages.' } };
            if (rid) await usage(env, { op: 'putResult', id: b.installId, rid, data: { state: 'failed', message: out.body.message } });
            return out;
          }
          if (!pack.flashcards.length && !pack.quiz.length) {
            await refund('pack');
            const out = { status: 422, body: { error: 'unreadable', message: pack.notes || 'The pages were too hard to read. Try again in better light, one page at a time.' } };
            if (rid) await usage(env, { op: 'putResult', id: b.installId, rid, data: { state: 'failed', message: out.body.message } });
            return out;
          }
          const left = (await usage(env, { op: 'peek', id: b.installId, caps })).packsLeft;
          if (rid) await usage(env, { op: 'putResult', id: b.installId, rid, data: { state: 'done', pack, left } });
          return { status: 200, body: { pack, left } };
        })();
        if (ctx && ctx.waitUntil) ctx.waitUntil(job);
        const out = await job;
        return json(out.body, out.status, cors);
      }

      if (path === '/grade') {
        const imgs = Array.isArray(b.images) ? b.images : [];
        if (!imgs.length || imgs.length > 4) return json({ error: 'bad_images', message: 'Add 1 to 4 photos of the finished worksheet.' }, 400, cors);
        if (imgs.some((x) => typeof x !== 'string' || x.length > MAX_IMAGE_CHARS)) return json({ error: 'too_big', message: 'A photo is too large.' }, 413, cors);
        const u = await take('grade');
        if (!u.ok) return json({ error: u.reason, message: limitMessage(u, 'You have used this month\'s homework checks.') }, 429, cors);
        const content = [];
        imgs.forEach((data, i) => { content.push({ text: 'Worksheet photo ' + (i + 1) + ':' }); content.push({ inlineData: { mimeType: 'image/jpeg', data } }); });
        const ref = clip(b.reference, 6000);
        content.push({ text: 'Subject: ' + (subject || 'not given') + '. Grade: ' + (grade || 'not given') + '.\nTopic names to use for "topic" when they fit: ' + (Array.isArray(b.topics) && b.topics.length ? b.topics.slice(0, 8).map((t) => clip(t, 60)).join('; ') : 'none, make up short ones') + '.\nReference notes from the study pack:\n' + (ref || 'none') + '\nCheck the homework now.' });
        try {
          const r = extractJson(await callModel(env, SYSTEM_GRADE + (es ? LANG_ES + GRADE_ES_LIST : ''), content, SCHEMA_GRADE));
          const items = (Array.isArray(r.items) ? r.items : []).slice(0, 40).map((x) => ({
            num: clip(x && x.num, 20), q: clip(x && x.q, 250), childAnswer: clip(x && x.childAnswer, 200),
            status: ['right', 'wrong', 'unsure'].includes(x && x.status) ? x.status : 'unsure',
            rightAnswer: clip(x && x.rightAnswer, 250), whyWrong: clip(x && x.whyWrong, 300), parentTip: clip(x && x.parentTip, 250), topic: clip(x && x.topic, 60),
          })).filter((x) => x.q || x.childAnswer);
          if (!items.length) throw new Error('empty');
          return json({ summary: clip(r.summary, 300), items }, 200, cors);
        } catch (e) {
          console.log('grade failed', String(e && e.message));
          await refund('grade');
          return json({ error: 'generation_failed', message: 'Could not read that worksheet. You were not charged. Try a flat, well-lit photo of one page.' }, 502, cors);
        }
      }

      if (path === '/more') {
        const weak = (Array.isArray(b.weak) ? b.weak : []).slice(0, 12).map((w) => clip(w, 300)).filter(Boolean);
        if (!weak.length) return json({ error: 'bad_request', message: 'Nothing to practice yet.' }, 400, cors);
        const u = await take('more');
        if (!u.ok) return json({ error: u.reason, message: limitMessage(u, 'You have used this month\'s extra practice sets.') }, 429, cors);
        try {
          const text = await callModel(env, SYSTEM_MORE + (es ? LANG_ES + MORE_ES_LIST : ''), [{ text: 'Subject: ' + (subject || 'not given') + '. Grade: ' + (grade || 'not given') + '. Missed items:\n- ' + weak.join('\n- ') }], SCHEMA_MORE);
          const quiz = cleanQuiz(extractJson(text).quiz, 8);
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
//   p|m|g|t:<installId>:<YYYY-MM>  monthly use per install (kept 13 months)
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
      ['n:', (k) => k.slice(k.indexOf(':', 2) + 1) < hour1],
    ];
    for (const [prefix, old] of rules) await this.sweep(prefix, (k) => old(k));
    await this.sweep('r:', (k, v) => !v || !v.t || now.getTime() - v.t > RESULT_KEEP_MS, true);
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
    const PFX = { pack: 'p', more: 'm', grade: 'g', teach: 't' }, CAP = { pack: 'packs', more: 'more', grade: 'grade', teach: 'teach' };
    const key = (k) => PFX[k] + ':' + b.id + ':' + ym, kDay = 'd:' + ymd;
    const kIpDay = b.ip ? 'i:' + b.ip + ':' + ymd : null, kIpMin = b.ip ? 'n:' + b.ip + ':' + ymdhm : null;
    const caps = b.caps || {};
    const used = {};
    for (const k of Object.keys(PFX)) used[k] = (await st.get(key(k))) || 0;
    const d = (await st.get(kDay)) || 0;
    const left = () => ({ packsLeft: Math.max(0, caps.packs - used.pack), moreLeft: Math.max(0, caps.more - used.more), gradeLeft: Math.max(0, caps.grade - used.grade), teachLeft: Math.max(0, caps.teach - used.teach) });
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
