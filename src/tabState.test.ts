// The tab store's parsing is pure: rows in, tab state out. These tests pin the fail-safe edges
// that keep the plugin from treating an unreadable store as "every tab is closed".
import { assert, test } from 'orca/testing'
import {
  parseActiveProfileId,
  parseOpenTabsOutput,
  parseTabRows,
  resolveProfileStateDbPath,
  tabStateOf,
  type OpenTabs
} from './tabState'

const WT = '1c619491-03e3-4588-9620-78e92dca3057::/Users/zyb/orca/workspaces/x'
const CHAT = '5588d9f3-5215-4ec7-9aa5-591219208523'
const TERM = '1cc6a6da-cb3e-4f9f-a533-7ceff1a451a3'

function row(worktreeId: string, payload: unknown): { k: string; p: string } {
  return {
    k: JSON.stringify(['unifiedTabs', worktreeId]),
    p: typeof payload === 'string' ? payload : JSON.stringify(payload)
  }
}

const chatTab = { id: `structured-agent-session-${CHAT}`, entityId: CHAT, contentType: 'agent-session' }
const termTab = { id: TERM, entityId: TERM, contentType: 'terminal' }

test('parses agent-session and terminal entityIds out of the parts rows', () => {
  const tabs = parseTabRows([row(WT, [chatTab, termTab])])

  assert.ok(tabs)
  assert.deepEqual([...tabs.agentSessionIds], [CHAT])
  assert.deepEqual([...tabs.terminalIds], [TERM])
})

test('an empty payload (an empty string or []) is a workspace with no open tabs, not an error', () => {
  const tabs = parseTabRows([row(WT, '[]'), row('other', '')])

  assert.ok(tabs)
  assert.equal(tabs.agentSessionIds.size, 0)
  assert.equal(tabs.terminalIds.size, 0)
})

test('a bad row is skipped on its own and the other workspaces still parse', () => {
  const tabs = parseTabRows([
    { k: '{not json', p: '[]' },
    { k: JSON.stringify(['unifiedTabs', 'x']), p: '{broken' },
    { k: JSON.stringify(['editors', 'x']), p: JSON.stringify([chatTab]) },
    { k: JSON.stringify(['unifiedTabs', WT]), p: JSON.stringify([{ entityId: CHAT, contentType: 'preview' }]) },
    row(WT, [chatTab]),
    'not a row'
  ])

  assert.ok(tabs)
  assert.deepEqual([...tabs.agentSessionIds], [CHAT])
  assert.equal(tabs.terminalIds.size, 0)
})

test('anything that is not an array of rows reads as null, never as an empty store', () => {
  assert.equal(parseTabRows(null), null)
  assert.equal(parseTabRows({ k: '[]' }), null)
  assert.equal(parseTabRows('[]'), null)
  assert.equal(parseOpenTabsOutput('not json'), null)
  assert.equal(parseOpenTabsOutput('{"rows":[]}'), null)
})

test('a payload column stored as JSON text parses the same way as an object array', () => {
  // SQLite hands `payload` back as whatever type it stored: here a string holding the tab array.
  const tabs = parseTabRows([
    { k: JSON.stringify(['unifiedTabs', WT]), p: JSON.stringify([chatTab]) }
  ])

  assert.ok(tabs)
  assert.deepEqual([...tabs.agentSessionIds], [CHAT])
})

test('the -json output of sqlite3 parses into tabs, and empty output does not', () => {
  const direct = parseOpenTabsOutput(JSON.stringify([row(WT, [chatTab])]))
  assert.ok(direct)
  assert.deepEqual([...direct.agentSessionIds], [CHAT])

  // A renamed table or column makes sqlite3 print nothing: that must never read as "no tabs open".
  assert.equal(parseOpenTabsOutput(''), null)
})

test('the profile index names the active profile; a bad document does not', () => {
  assert.equal(parseActiveProfileId('{"activeProfileId":"local-default"}'), 'local-default')
  assert.equal(parseActiveProfileId('{"activeProfileId":""}'), null)
  assert.equal(parseActiveProfileId('{"activeProfileId":42}'), null)
  assert.equal(parseActiveProfileId('[]'), null)
  assert.equal(parseActiveProfileId('nope'), null)
})

test('the state db path resolves only for an sqlite authority and a named profile', () => {
  const index = '{"activeProfileId":"local-default"}'
  assert.equal(
    resolveProfileStateDbPath('/orca', index, 'sqlite\n'),
    '/orca/profiles/local-default/profile-state.db'
  )
  assert.equal(resolveProfileStateDbPath('/orca', index, 'postgres'), null)
  assert.equal(resolveProfileStateDbPath('/orca', index, ''), null)
  assert.equal(resolveProfileStateDbPath('/orca', '{}', 'sqlite'), null)
  assert.equal(resolveProfileStateDbPath('/orca', 'not json', 'sqlite'), null)
})

test('a terminal session is recognised by its terminalId only', () => {
  const tabs: OpenTabs = {
    agentSessionIds: new Set([CHAT]),
    terminalIds: new Set([TERM])
  }
  assert.equal(tabStateOf({ terminalId: TERM, sessionId: CHAT, orcaSessionId: CHAT }, tabs), 'open')
  assert.equal(tabStateOf({ terminalId: 'term-other', sessionId: CHAT, orcaSessionId: CHAT }, tabs), 'closed')
})

test('a chat is open when either its row id or its canonical Orca id has a tab', () => {
  const tabs: OpenTabs = { agentSessionIds: new Set([CHAT]), terminalIds: new Set() }
  assert.equal(tabStateOf({ terminalId: null, sessionId: CHAT, orcaSessionId: 'orcasession-1' }, tabs), 'open')
  assert.equal(tabStateOf({ terminalId: null, sessionId: '/tmp/pi.jsonl', orcaSessionId: CHAT }, tabs), 'open')
  assert.equal(tabStateOf({ terminalId: null, sessionId: 'other', orcaSessionId: null }, tabs), 'closed')
})

test('an unreadable store is unknown, even for a session that is not in any list', () => {
  assert.equal(tabStateOf({ terminalId: TERM, sessionId: CHAT, orcaSessionId: CHAT }, null), 'unknown')
  assert.equal(tabStateOf({ terminalId: null, sessionId: null, orcaSessionId: null }, null), 'unknown')
})