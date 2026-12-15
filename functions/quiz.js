const QUIZ_SIZE = 15
const INTERVAL_DAYS = [0, 1, 3, 7, 21, 60]
const MAX_BOX = INTERVAL_DAYS.length - 1

function shuffle(items) {
  const a = [...items]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function article(german) {
  return german.trim().split(/\s+/)[0].toLowerCase().match(/^(der|die|das)$/)?.[0] ?? null
}

function pickDue(words) {
  const now = new Date().toISOString()
  const due = shuffle(words.filter(w => w.box > 0 && w.due_at <= now))
    .sort((a, b) => a.box - b.box)
  const fresh = words
    .filter(w => w.box === 0)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
  const later = words
    .filter(w => w.box > 0 && w.due_at > now)
    .sort((a, b) => a.due_at.localeCompare(b.due_at))
  return [...due, ...fresh, ...later].slice(0, QUIZ_SIZE)
}

function distractors(word, words, field) {
  const art = article(word.german)
  const seen = new Set([word[field]])
  return shuffle(words)
    .map(w => ({
      text: w[field],
      score: (article(w.german) === art ? 0 : 10) + Math.abs(w[field].length - word[field].length) + Math.random() * 3
    }))
    .sort((a, b) => a.score - b.score)
    .filter(c => !seen.has(c.text) && seen.add(c.text))
    .slice(0, 3)
    .map(c => c.text)
}

export async function onRequestGet({ env, request }) {
  const mode = new URL(request.url).searchParams.get("mode")
  const pickers = {
    due: pickDue,
    newest: words => shuffle([...words].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, QUIZ_SIZE))
  }
  if (!Object.hasOwn(pickers, mode)) {
    return new Response("mode must be due or newest", { status: 400 })
  }

  const { results: words } = await env.DB.prepare("SELECT * FROM words").all()
  const selected = pickers[mode](words)

  const questions = selected.map(word => word.box >= 2 && Math.random() < 0.5
    ? {
        word_id: word.id,
        direction: "en-de",
        prompt: word.english,
        correct: word.german,
        options: shuffle([word.german, ...distractors(word, words, "german")])
      }
    : {
        word_id: word.id,
        direction: "de-en",
        prompt: word.german,
        correct: word.english,
        options: shuffle([word.english, ...distractors(word, words, "english")])
      })

  return Response.json({ questions })
}

export async function onRequestPost({ request, env }) {
  const { results } = await request.json()

  if (!Array.isArray(results) || results.length === 0) {
    return new Response("Missing results", { status: 400 })
  }

  const ids = results.map(r => r.word_id)
  const { results: rows } = await env.DB.prepare(
    `SELECT id, box FROM words WHERE id IN (${ids.map(() => "?").join(",")})`
  ).bind(...ids).all()
  const boxes = new Map(rows.map(r => [r.id, r.box]))

  const stmt = env.DB.prepare(
    `UPDATE words SET
       correct_count = correct_count + ?1,
       total_count = total_count + 1,
       box = ?2,
       due_at = ?3
     WHERE id = ?4`
  )

  const now = Date.now()
  const updates = results.filter(r => boxes.has(r.word_id)).map(r => {
    const box = r.correct ? Math.min(boxes.get(r.word_id) + 1, MAX_BOX) : 1
    const dueAt = new Date(now + (r.correct ? INTERVAL_DAYS[box] : 0) * 86400000).toISOString()
    return stmt.bind(r.correct ? 1 : 0, box, dueAt, r.word_id)
  })

  if (updates.length > 0) await env.DB.batch(updates)

  return Response.json({ ok: true })
}
