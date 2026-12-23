import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { undoneChanges } from '../../src/domain/today.ts'
import type { ChangeSummary } from '../../src/domain/ports.ts'
import { workspaceNotebook } from '../../src/domain/notebook-ref.ts'
import { refusal } from '../helpers/refusal.ts'
import { AGENT, NB, fixtureService } from '../helpers/service.ts'

const access = { notebooks: [NB] }

describe('the Today view', () => {
  it('sorts open actions by when they are due, and hides none', async () => {
    const { service, apply } = await fixtureService()
    await apply([
      { op: 'add', kind: 'action', text: 'Due today', due: '2026-10-17' },
      { op: 'add', kind: 'action', text: 'In a week', due: '2026-10-24' },
      { op: 'add', kind: 'action', text: 'In eight days', due: '2026-10-25' },
    ])
    const t = await service.todayView(access, {})
    assert.equal(t.today.date, '2026-10-17')
    assert.deepEqual(
      t.actions.overdue.items.map((i) => i.fields.due),
      ['2026-10-14', '2026-10-16', '2026-10-16'],
    )
    const texts = (l: { items: { text: string }[] }) => l.items.map((i) => i.text)
    assert.deepEqual(texts(t.actions.today), ['Due today'])
    assert.deepEqual(texts(t.actions.next_7_days), ['In a week'])
    assert.deepEqual(texts(t.actions.later), ['In eight days'])
    // One has no date; the other has a date that isn't one, typed by hand.
    assert.deepEqual(texts(t.actions.undated), [
      'Review the SSO release notes',
      'Renew the design tool licences',
    ])
    assert.deepEqual(
      t.waiting.items.map((i) => i.fields.since),
      ['2026-10-06', '2026-10-09'],
    )
    assert.equal(t.focus.length, 3)
    assert.equal(t.reminders.length, 4)
  })

  it('says which changes can be undone, and follows undo and redo', async () => {
    const { service, apply } = await fixtureService()
    const added = await apply([{ op: 'add', kind: 'inbox', text: 'A thought' }])
    const undone = await service.undo(NB, added.change_id!, AGENT)
    const states = async () =>
      (await service.todayView(access, {})).changes.map((c) => [c.change_id, c.undone, c.can_undo])
    assert.deepEqual(await states(), [
      [undone.change_id, false, true],
      [added.change_id, true, false],
    ])
    const redone = await service.undo(NB, undone.change_id, AGENT)
    assert.deepEqual(await states(), [
      [redone.change_id, false, true],
      [undone.change_id, true, false],
      [added.change_id, false, true],
    ])
  })

  it('only covers notebooks the caller can read', async () => {
    const { service } = await fixtureService()
    const e = await refusal(service.todayView(access, { notebooks: ['workspace:northwind:alex'] }))
    assert.equal(e.code, 'forbidden')
  })
})

describe('undo', () => {
  it('refuses to undo the change that made the folder a notebook', async () => {
    const { service } = await fixtureService()
    const work = workspaceNotebook('northwind', 'alex')
    const started = await service.init(work, { actor: AGENT, timezone: 'UTC' })
    const e = await refusal(service.undo(work, started.change_id, AGENT))
    assert.equal(e.code, 'invalid_value')
    assert.match(e.message, /made this folder a notebook/)
    const t = await service.todayView({ notebooks: [work] }, {})
    assert.deepEqual(
      t.changes.map((c) => c.can_undo),
      [false],
    )
  })
})

describe('undoneChanges', () => {
  it('ignores changes that only mention undoing', () => {
    const change = (changeId: string, summary: string): ChangeSummary => ({
      changeId,
      summary,
      author: { name: 'a', email: 'a@example.com' },
      time: '2026-10-17T14:05:00Z',
      paths: [],
    })
    assert.equal(
      undoneChanges([change('ch_bbbbbbbb', 'Added "Undid ch_aaaaaaaa (x)" to inbox.md')]).size,
      0,
    )
  })
})
