// The Today page: a client of the HTTP API like any other, with the notebook's token and nothing
// more. Notebook text is only ever put on the page as text, never as HTML.

const TOKEN = 'cos-notebook-token'
const REFRESH_MS = 60_000

/** @param {string} id */
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id))

/** @typedef {{ id: string, notebook: string, text: string, fields: Record<string, string | string[]> }} Item */
/** @typedef {{ items: Item[], total: number }} List */
/** @typedef {{ notebook: string, change_id: string | null, summary: string, by: string, time: string, undone: boolean, can_undo: boolean }} Change */
/**
 * @typedef {{
 *   today: { date: string, time: string, weekday: string, timezone: string },
 *   notebooks: { notebook: string, space: string }[],
 *   focus: Item[], reminders: Item[],
 *   actions: { overdue: List, today: List, next_7_days: List, later: List, undated: List },
 *   waiting: List, changes: Change[],
 * }} Today
 */

/** @type {string | null} */
let token = null
/** The notebooks to show; all of them when null. @type {string | null} */
let only = null
/** Every notebook the token can read, for the filter. @type {{ notebook: string, space: string }[]} */
let notebooks = []
let laterOpen = false
/** Only the newest load may draw the page. */
let loads = 0

// ---------- the API ----------

class ApiError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/** @param {string} path @param {unknown} [body] */
async function api(path, body) {
  let res
  try {
    res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Cos-Client': 'dashboard',
        'X-Cos-Source': 'page',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  } catch {
    throw new ApiError(0, "Can't reach the notebook. Is cos-notebook serve still running?")
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok)
    throw new ApiError(res.status, json.error?.message ?? `The server said ${res.status}.`)
  return json
}

/** @param {string} notebook */
const inNotebook = (notebook) => `/v1/notebooks/${encodeURIComponent(notebook)}`

// ---------- building the page ----------

/**
 * @param {string} tag
 * @param {{ class?: string, title?: string } | null} attrs
 * @param {...(Node | string | null)} children
 */
function el(tag, attrs, ...children) {
  const node = document.createElement(tag)
  if (attrs?.class) node.className = attrs.class
  if (attrs?.title) node.title = attrs.title
  node.append(...children.filter((c) => c !== null))
  return node
}

/** @param {string} label @param {string} cls @param {(b: HTMLButtonElement) => void} onClick */
function button(label, cls, onClick) {
  const b = /** @type {HTMLButtonElement} */ (el('button', { class: cls }, label))
  b.type = 'button'
  b.addEventListener('click', () => onClick(b))
  return b
}

/** Item text, with [[names]] in bold and web links as links. @param {string} text */
function rich(text) {
  const out = document.createDocumentFragment()
  let at = 0
  for (const m of text.matchAll(/\[\[([^\]|#]+)[^\]]*\]\]|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g)) {
    out.append(text.slice(at, m.index))
    if (m[1]) out.append(el('strong', null, m[1]))
    else {
      const a = /** @type {HTMLAnchorElement} */ (el('a', null, m[2] ?? ''))
      a.href = m[3] ?? ''
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      out.append(a)
    }
    at = m.index + m[0].length
  }
  out.append(text.slice(at))
  return out
}

/** @param {string} date YYYY-MM-DD @param {Intl.DateTimeFormatOptions} [style] */
function day(date, style = { weekday: 'short', month: 'short', day: 'numeric' }) {
  const d = new Date(`${date}T12:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(d.getTime())) return date
  return d.toLocaleDateString(undefined, { ...style, timeZone: 'UTC' })
}

/** @param {string} from @param {string} to */
const daysBetween = (from, to) =>
  Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000)

/** @param {number} n @param {string} one @param {string} [many] */
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** `workspace:northwind:alex` → `northwind`; shown only when there are several. @param {string} name */
function spaceName(name) {
  const [kind, owner] = name.split(':')
  return kind === 'workspace' ? (owner ?? name) : 'personal'
}

/** @param {Item} item @param {string | null} note */
function meta(item, note) {
  const parts = [note, notebooks.length > 1 ? spaceName(item.notebook) : null].filter(Boolean)
  return parts.length ? el('p', { class: 'meta' }, parts.join(' · ')) : null
}

/** @param {Item} item @param {string | null} note @param {string} verb */
function checkable(item, note, verb) {
  const row = el('li', { class: 'item' })
  const plain = item.text.replace(/\[\[|\]\]/g, '')
  const check = button('', 'check', () => complete(item, row, check))
  check.setAttribute('aria-label', `${verb}: ${plain}`)
  row.append(check, el('div', { class: 'body' }, el('p', null, rich(item.text)), meta(item, note)))
  return row
}

/** @param {Item} item */
const line = (item) =>
  el(
    'li',
    { class: 'item' },
    el('div', { class: 'body' }, el('p', null, rich(item.text)), meta(item, null)),
  )

/** @param {List} list @param {(i: Item) => Node} row */
function rows(list, row) {
  const ul = el('ul', null, ...list.items.map(row))
  const more = list.total - list.items.length
  if (more > 0) ul.append(el('li', { class: 'empty' }, `and ${more} more in the notebook`))
  return ul
}

/** @param {string} title @param {...(Node | null)} children */
const section = (title, ...children) => el('section', null, el('h2', null, title), ...children)

/** @param {Today} t */
function draw(t) {
  const { overdue, today, next_7_days: week, later, undated } = t.actions
  const now = t.today.date
  $('date').textContent = day(now, { weekday: 'long', month: 'long', day: 'numeric' })
  $('summary').replaceChildren(
    overdue.total ? el('span', { class: 'late' }, `${overdue.total} overdue`) : 'Nothing overdue',
    `, ${today.total} due today, waiting on ${count(t.waiting.total, 'thing')}`,
  )

  $('spaces').hidden = notebooks.length < 2
  $('spaces').replaceChildren(
    ...[null, ...notebooks.map((n) => n.notebook)].map((name) => {
      const b = button(name === null ? 'All' : spaceName(name), '', () => {
        only = name
        void load()
      })
      b.setAttribute('aria-pressed', String(only === name))
      return b
    }),
  )

  /** @param {string} title @param {List} list @param {(i: Item) => string | null} note @param {string} [cls] */
  const group = (title, list, note, cls) =>
    list.total
      ? el(
          'div',
          { class: 'group' },
          el('h3', cls ? { class: cls } : null, title),
          rows(list, (i) => checkable(i, note(i), 'Mark done')),
        )
      : null
  /** @param {Item} i */
  const dueOn = (i) => `due ${day(String(i.fields.due))}`
  const open = overdue.total + today.total + week.total + undated.total
  /** @type {HTMLDetailsElement | null} */
  let more = null
  if (later.total) {
    more = /** @type {HTMLDetailsElement} */ (
      el(
        'details',
        null,
        el('summary', null, `Later (${later.total})`),
        rows(later, (i) => checkable(i, dueOn(i), 'Mark done')),
      )
    )
    more.open = laterOpen
    more.addEventListener('toggle', () => (laterOpen = more?.open ?? false))
  }

  $('main').replaceChildren(
    ...[
      t.focus.length ? section('Focus', el('ul', null, ...t.focus.map(line))) : null,
      section(
        'To do',
        open || later.total
          ? null
          : el(
              'p',
              { class: 'empty' },
              'Nothing open. Tell an assistant what you promised someone, and it shows up here.',
            ),
        group(
          'Overdue',
          overdue,
          (i) => {
            const late = daysBetween(String(i.fields.due), now)
            return `${dueOn(i)}, ${count(late, 'day')} ago`
          },
          'late',
        ),
        group('Today', today, () => null),
        group('Next 7 days', week, dueOn),
        group('No date', undated, (i) =>
          i.fields.due ? `“${String(i.fields.due)}” isn't a date` : null,
        ),
        more,
      ),
      section(
        'Waiting on others',
        t.waiting.total
          ? rows(t.waiting, (i) => {
              const since = String(i.fields.since ?? '')
              return checkable(i, since ? `since ${day(since)}` : null, 'Mark received')
            })
          : el('p', { class: 'empty' }, 'Nobody owes you anything right now.'),
      ),
      t.reminders.length ? section('Reminders', el('ul', null, ...t.reminders.map(line))) : null,
    ].filter((n) => n !== null),
  )

  const title = el('h2', null, 'What changed')
  title.id = 'changes-title'
  $('changes').replaceChildren(
    title,
    t.changes.length
      ? el('ul', null, ...t.changes.map(changeRow))
      : el('p', { class: 'empty' }, 'No changes yet.'),
  )
  $('updated').textContent =
    `Updated ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
}

/** @param {Change} c */
function changeRow(c) {
  const when = new Date(c.time).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
  const what = plainSummary(c.summary)
  const who = [c.by, when, notebooks.length > 1 ? spaceName(c.notebook) : null].filter(Boolean)
  const act = button('Undo', 'link', (b) => {
    b.disabled = true
    void undo(c.notebook, String(c.change_id))
  })
  act.setAttribute('aria-label', `Undo: ${what}`)
  return el(
    'li',
    { class: c.undone ? 'change undone' : 'change' },
    el(
      'div',
      null,
      el('p', { class: 'what' }, what),
      el('p', { class: 'meta' }, `${who.join(' · ')}${c.undone ? ' · undone' : ''}`),
    ),
    c.can_undo ? act : null,
  )
}

/** A change's summary for people: no file endings or change ids, and an undone undo is a redo.
 * @param {string} summary */
function plainSummary(summary) {
  let text = summary
  let undos = 0
  for (let m; (m = /^Undid ch_\w+ \((.*)\)$/s.exec(text)); undos++) text = m[1] ?? ''
  const prefix = undos === 0 ? '' : undos % 2 ? 'Undid: ' : 'Redid: '
  return prefix + text.replace(/\[\[|\]\]/g, '').replace(/\.md\b/g, '')
}

// ---------- acting ----------

/** @type {ReturnType<typeof setTimeout> | undefined} */
let toastTimer
/** @param {string} text @param {HTMLElement} [action] */
function toast(text, action) {
  clearTimeout(toastTimer)
  $('toast').replaceChildren(text, ...(action ? [action] : []))
  toastTimer = setTimeout(() => $('toast').replaceChildren(), 8000)
}

/** @param {unknown} e */
const problem = (e) => toast(e instanceof Error ? e.message : 'Something went wrong.')

/** @param {Item} item @param {HTMLElement} row @param {HTMLButtonElement} check */
async function complete(item, row, check) {
  check.disabled = true
  row.classList.add('busy')
  try {
    const r = await api(`${inNotebook(item.notebook)}/changes`, {
      operations: [{ op: 'complete', id: item.id }],
    })
    toast(
      'Checked off.',
      r.change_id ? button('Undo', 'link', () => void undo(item.notebook, r.change_id)) : undefined,
    )
  } catch (e) {
    problem(e)
  }
  await load()
}

/** @param {string} notebook @param {string} changeId */
async function undo(notebook, changeId) {
  try {
    await api(`${inNotebook(notebook)}/undo`, { change_id: changeId })
    toast('Undone.')
  } catch (e) {
    problem(e)
  }
  await load()
}

// ---------- loading ----------

async function load() {
  if (!token) return connect()
  const mine = ++loads
  try {
    const list = (await api('/v1/notebooks')).notebooks
    const t = await api(`/v1/today${only ? `?notebooks=${encodeURIComponent(only)}` : ''}`)
    if (mine !== loads) return
    notebooks = list
    $('connect').hidden = true
    $('page').hidden = false
    draw(t)
  } catch (e) {
    if (mine !== loads) return
    if (e instanceof ApiError && e.status === 401) {
      forget()
      connect("That token doesn't open this notebook.")
    } else if ($('page').hidden) connect(e instanceof Error ? e.message : '')
    else problem(e)
  }
}

/** @param {string} [message] */
function connect(message = '') {
  $('page').hidden = true
  $('connect').hidden = false
  $('connect-error').textContent = message
  $('token').focus()
}

function forget() {
  token = null
  localStorage.removeItem(TOKEN)
}

/** @param {string} value */
function remember(value) {
  token = value
  localStorage.setItem(TOKEN, value)
}

/** `serve` prints a link with the token after `#`, which browsers never send to a server. Take it
 * and clear it from the address bar and the history entry. */
function tokenFromLink() {
  const m = /^#token=([\w-]+)$/.exec(location.hash)
  if (!m?.[1]) return
  history.replaceState(null, '', location.pathname)
  remember(m[1])
}

$('connect').addEventListener('submit', (e) => {
  e.preventDefault()
  const input = /** @type {HTMLInputElement} */ ($('token'))
  const value = input.value.trim()
  input.value = ''
  // A header can't carry other characters, and no token has them.
  if (!/^[\x21-\x7e]+$/.test(value)) return connect("That doesn't look like a token.")
  remember(value)
  void load()
})
$('forget').addEventListener('click', () => {
  forget()
  connect()
})
window.addEventListener('hashchange', () => {
  tokenFromLink()
  void load()
})
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void load()
})
setInterval(() => {
  if (token && document.visibilityState === 'visible') void load()
}, REFRESH_MS)

token = localStorage.getItem(TOKEN)
tokenFromLink()
void load()
