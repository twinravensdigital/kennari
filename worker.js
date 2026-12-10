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
 *   GLOBAL_DAILY_CAP    var (optional). Hard stop for the whole service per day, so a bug or abuse cannot run up a bill. Default 400.
 *   ALLOWED_ORIGINS     var (optional). Comma separated. Leave empty to allow the app (Capacitor uses https://localhost).
 */

const MAX_BODY = 6_000_000;
const MAX_IMAGES = 6;
const MAX_IMAGE_CHARS = 1_800_000;

const SYSTEM = `You help parents help their child study for a school test. You receive photos of workbook or textbook pages.
Return ONLY one JSON object, no markdown fences, no commentary. Rules:
- Use ONLY what is on the pages. Do not add outside facts. If a page is blurry or cut off, say so in "notes" and mark affected items "check": true instead of guessing.
- Write for a busy parent who may not remember the subject, and for the child's grade level.
- Every flashcard and quiz question needs "source": a short exact snippet (max 20 words) copied from the page that supports it. If you cannot find one, set "check": true.
- Keep wording simple. Flashcards: short fronts, short backs. Quiz: mix of "mc" (exactly 4 choices, "answer" is the exact text of the correct choice) and "short" (answer is a short phrase). "why" is one sentence a parent could say out loud to explain the answer.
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
 "flashcards": [{"front":"","back":"","hint":"","source":"","check":false}],
 "studyGuide": [{"heading":"","points":["",""]}],
 "quiz": [{"type":"mc","q":"","choices":["","","",""],"answer":"","why":"","source":"","check":false}]
}
Aim for 12 to 25 flashcards, 4 to 8 study guide sections, and 8 to 12 quiz questions, scaled to how much material there is.`;

const SYSTEM_MORE = `You write extra practice questions for a child, aimed at things they got wrong. You receive the questions or cards they missed.
Return ONLY one JSON object: {"quiz":[{"type":"mc","q":"","choices":["","","",""],"answer":"","why":"","source":"","check":false}]}
Write 6 NEW questions that test the same ideas in different words or with different numbers (not copies). "mc" has exactly 4 choices and "answer" is the exact text of the correct choice. "why" is one sentence a parent could say out loud. Set "source" to an empty string and "check" to false. Keep it at the child's grade level.`;

/* ---------- helpers ---------- */
function corsFor(request, env) {
  const h = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
  const list = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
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
    const item = { type, q: clip(q.q, 400), answer: clip(q.answer, 300), why: clip(q.why, 400), source: clip(q.source, 200), check: !!q.check };
    if (type === 'mc') {
      const ch = (Array.isArray(q.choices) ? q.choices : []).map((c) => clip(c, 200)).filter(Boolean).slice(0, 4);
      if (ch.length < 2 || !ch.includes(item.answer)) { item.type = 'short'; } else item.choices = ch;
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
    flashcards: (Array.isArray(raw.flashcards) ? raw.flashcards : []).slice(0, 40).map((c) => ({ front: clip(c && c.front, 300), back: clip(c && c.back, 400), hint: clip(c && c.hint, 200), source: clip(c && c.source, 200), check: !!(c && c.check) })).filter((c) => c.front && c.back),
    studyGuide: (Array.isArray(raw.studyGuide) ? raw.studyGuide : []).slice(0, 12).map((s) => ({ heading: clip(s && s.heading, 120), points: strs(s && s.points, 10, 300) })).filter((s) => s.heading && s.points.length),
    quiz: cleanQuiz(raw.quiz, 15),
  };
}

async function callModel(env, system, parts) {
  const model = env.MODEL || 'gemini-3.5-flash-lite';
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts }],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 8000 },
    }),
  });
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

/* ---------- routes ---------- */
export default {
  async fetch(request, env) {
    const cors = corsFor(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (request.method === 'GET' && path === '/health') return json({ ok: true, name: 'Kennari', keySet: !!env.GEMINI_API_KEY, model: env.MODEL || 'gemini-3.5-flash-lite', usageBinding: !!env.USAGE }, 200, cors);
      if (!env.USAGE) return json({ error: 'not_configured', message: 'USAGE binding missing.' }, 500, cors);
      const caps = {
        packs: num(env.FREE_PACKS_PER_MONTH, 5), more: num(env.MORE_PER_MONTH, 20), day: num(env.GLOBAL_DAILY_CAP, 400),
      };

      if (request.method === 'GET' && path === '/usage') {
        const id = url.searchParams.get('installId');
        if (!okId(id)) return json({ error: 'bad_install' }, 400, cors);
        return json(await usage(env, { op: 'peek', id, caps }), 200, cors);
      }

      if (request.method === 'POST' && (path === '/generate' || path === '/more')) {
        const len = num(request.headers.get('content-length'), 0);
        if (len > MAX_BODY) return json({ error: 'too_big', message: 'Those photos are too large. Try fewer pages.' }, 413, cors);
        const b = await request.json();
        if (!okId(b.installId)) return json({ error: 'bad_install' }, 400, cors);
        if (!env.GEMINI_API_KEY) return json({ error: 'not_configured', message: 'Server key missing.' }, 500, cors);
        const subject = clip(b.subject, 60), grade = clip(b.grade, 20);

        if (path === '/generate') {
          const imgs = Array.isArray(b.images) ? b.images : [];
          if (!imgs.length || imgs.length > MAX_IMAGES) return json({ error: 'bad_images', message: 'Add 1 to ' + MAX_IMAGES + ' pages.' }, 400, cors);
          if (imgs.some((s) => typeof s !== 'string' || s.length > MAX_IMAGE_CHARS)) return json({ error: 'too_big', message: 'A photo is too large.' }, 413, cors);
          const u = await usage(env, { op: 'take', kind: 'pack', id: b.installId, caps });
          if (!u.ok) return json({ error: u.reason, message: u.reason === 'busy' ? 'Kennari is very busy today. Please try again tomorrow.' : 'You have used this month\'s free packs.', left: u.left }, 429, cors);
          const content = [];
          imgs.forEach((data, i) => { content.push({ text: 'Page ' + (i + 1) + ':' }); content.push({ inlineData: { mimeType: 'image/jpeg', data } }); });
          content.push({ text: 'Subject: ' + (subject || 'not given') + '. Grade: ' + (grade || 'not given') + '. Test topic note from the parent: ' + clip(b.note, 200) + '. Build the study pack JSON now.' });
          let pack;
          try {
            const text = await callModel(env, SYSTEM, content);
            pack = cleanPack(extractJson(text));
          } catch (e) {
            await usage(env, { op: 'refund', kind: 'pack', id: b.installId });
            return json({ error: 'generation_failed', message: 'Could not build the pack from those photos. You were not charged. Try clearer, well-lit pages.' }, 502, cors);
          }
          if (!pack.flashcards.length && !pack.quiz.length) {
            await usage(env, { op: 'refund', kind: 'pack', id: b.installId });
            return json({ error: 'unreadable', message: pack.notes || 'The pages were too hard to read. Try again in better light, one page at a time.' }, 422, cors);
          }
          const left = await usage(env, { op: 'peek', id: b.installId, caps });
          return json({ pack, left: left.packsLeft }, 200, cors);
        }

        /* /more */
        const weak = (Array.isArray(b.weak) ? b.weak : []).slice(0, 12).map((w) => clip(w, 300)).filter(Boolean);
        if (!weak.length) return json({ error: 'bad_request', message: 'Nothing to practice yet.' }, 400, cors);
        const u = await usage(env, { op: 'take', kind: 'more', id: b.installId, caps });
        if (!u.ok) return json({ error: u.reason, message: u.reason === 'busy' ? 'Kennari is very busy today. Please try again tomorrow.' : 'You have used this month\'s extra practice sets.' }, 429, cors);
        try {
          const text = await callModel(env, SYSTEM_MORE, [{ text: 'Subject: ' + (subject || 'not given') + '. Grade: ' + (grade || 'not given') + '. Missed items:\n- ' + weak.join('\n- ') }]);
          const quiz = cleanQuiz(extractJson(text).quiz, 8);
          if (!quiz.length) throw new Error('empty');
          return json({ quiz }, 200, cors);
        } catch (e) {
          await usage(env, { op: 'refund', kind: 'more', id: b.installId });
          return json({ error: 'generation_failed', message: 'Could not make more practice right now. Try again in a moment.' }, 502, cors);
        }
      }
      return json({ error: 'not_found' }, 404, cors);
    } catch (e) {
      return json({ error: 'server_error', message: 'Something went wrong. Try again.' }, 500, cors);
    }
  },
};

/* ---------- Durable Object: counts usage so one install cannot run up the bill ---------- */
export class Usage {
  constructor(state) { this.state = state; }
  async fetch(request) {
    const b = await request.json();
    const now = new Date();
    const ym = now.toISOString().slice(0, 7), ymd = now.toISOString().slice(0, 10);
    const kPack = 'p:' + b.id + ':' + ym, kMore = 'm:' + b.id + ':' + ym, kDay = 'd:' + ymd;
    const st = this.state.storage;
    const caps = b.caps || {};
    const p = (await st.get(kPack)) || 0, m = (await st.get(kMore)) || 0, d = (await st.get(kDay)) || 0;
    const out = (o) => new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json' } });
    const left = () => ({ packsLeft: Math.max(0, caps.packs - p), moreLeft: Math.max(0, caps.more - m) });
    if (b.op === 'peek') return out({ ok: true, ...left() });
    if (b.op === 'take') {
      if (d >= caps.day) return out({ ok: false, reason: 'busy', left: left() });
      if (b.kind === 'pack') {
        if (p >= caps.packs) return out({ ok: false, reason: 'limit', left: left() });
        await st.put(kPack, p + 1);
      } else {
        if (m >= caps.more) return out({ ok: false, reason: 'limit', left: left() });
        await st.put(kMore, m + 1);
      }
      await st.put(kDay, d + 1);
      return out({ ok: true });
    }
    if (b.op === 'refund') {
      if (b.kind === 'pack' && p > 0) await st.put(kPack, p - 1);
      if (b.kind === 'more' && m > 0) await st.put(kMore, m - 1);
      if (d > 0) await st.put(kDay, d - 1);
      return out({ ok: true });
    }
    return out({ ok: false });
  }
}
