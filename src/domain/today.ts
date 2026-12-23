// What is on the person's plate today, worked out from the notes: open actions by when they are
// due, and which recent changes can still be undone. Shared by start_session and the Today page.

import type { Item } from '../format/note.ts'
import { isDate } from '../format/values.ts'
import type { ChangeSummary } from './ports.ts'
import { isOpen, itemKind, type Hit, type LoadedNotebook } from './reads.ts'
import { daysBetween } from './time.ts'

export interface OpenActions {
  overdue: Hit[]
  today: Hit[]
  /** Due in the next seven days, after today. */
  next_7_days: Hit[]
  later: Hit[]
  /** No due date, or one that isn't a date (a hand-edited line): never hidden. */
  undated: Hit[]
}

const field = (item: Item, key: string) => item.fields.find((f) => f.key === key)?.value

/** Sorted by a date field, items without one last. */
function byDate(hits: Hit[], key: string): Hit[] {
  const date = (h: Hit) => field(h.item, key) ?? '9999'
  return hits.sort((a, b) => date(a).localeCompare(date(b)))
}

/** Open actions by when they are due, each notebook's "today" in its own time zone. */
export function openActions(nbs: readonly LoadedNotebook[]): OpenActions {
  const out: OpenActions = { overdue: [], today: [], next_7_days: [], later: [], undated: [] }
  for (const nb of nbs) {
    for (const item of nb.copy.items()) {
      if (itemKind(item) !== 'action' || !isOpen(item)) continue
      const due = field(item, 'due')
      if (due === undefined || !isDate(due)) {
        out.undated.push({ nb, item })
        continue
      }
      const days = daysBetween(nb.now.date, due)
      const bucket =
        days < 0 ? 'overdue' : days === 0 ? 'today' : days <= 7 ? 'next_7_days' : 'later'
      out[bucket].push({ nb, item })
    }
  }
  for (const k of ['overdue', 'today', 'next_7_days', 'later'] as const) byDate(out[k], 'due')
  return out
}

/** What the person is waiting on, longest wait first. */
export function openWaiting(nbs: readonly LoadedNotebook[]): Hit[] {
  const hits = nbs.flatMap((nb) =>
    nb.copy
      .items()
      .filter((item) => itemKind(item) === 'waiting' && isOpen(item))
      .map((item) => ({ nb, item })),
  )
  return byDate(hits, 'since')
}

/** The changes that made the folder a notebook. Undoing one would delete the notebook's files. */
export const STARTED = 'Started the notebook'
export const ADOPTED = 'Adopted the notebook'
export const AS_THEY_WERE = 'Notes as they were when the notebook was adopted'

export function startsNotebook(summary: string): boolean {
  return [STARTED, ADOPTED, AS_THEY_WERE].some((s) => summary.startsWith(s))
}

/** Marks one notebook's changes, newest first, that a later change undid. */
export function undoneChanges(changes: readonly ChangeSummary[]): Set<string> {
  const undone = new Set<string>()
  for (const c of changes) {
    if (c.changeId !== null && undone.has(c.changeId)) continue
    const m = /^Undid (ch_[a-z0-9]+) /.exec(c.summary)
    if (m) undone.add(m[1]!)
  }
  return undone
}
