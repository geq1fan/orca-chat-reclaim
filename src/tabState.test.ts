// The tab store's parsing is pure: rows in, tab state out. These tests pin the fail-safe edges
// that keep the plugin from treating an unreadable store as "every tab is closed".
import { assert, test } from 'orca/testing'
import {
  parseActiveProfileId,
  parseOpenTabsOutput,
  parseTabRows,
  resolveProfileStateDbPath,
  sessionTabIds,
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

test('an empty tab array is a workspace with no open tabs; an empty string is not the same thing', () => {
  const tabs = parseTabRows([row(WT, '[]'), row('other', [])])

  assert.ok(tabs)
  assert.equal(tabs.agentSessionIds.size, 0)
  assert.equal(tabs.terminalIds.size, 0)

  // Orca stores a workspace without tabs as `[]`. An empty string (or NULL) is a payload this
  // version does not understand: reading it as "no tabs" would make that workspace's sessions
  // reclaimable.
  assert.equal(parseTabRows([row(WT, '')]), null)
  assert.equal(parseTabRows([{ k: JSON.stringify(['unifiedTabs', WT]), p: null }]), null)
})

test('any unrecognised unifiedTabs row makes the whole read unknown instead of losing a workspace', () => {
  assert.equal(parseTabRows([row(WT, [chatTab]), { k: '{not json', p: '[]' }]), null)
  assert.equal(parseTabRows([row(WT, [chatTab]), row('other', '{broken')]), null)
  assert.equal(parseTabRows([row(WT, [chatTab]), row('other', JSON.stringify({ tabs: [chatTab] }))]), null)
  assert.equal(parseTabRows([row(WT, [chatTab]), { k: JSON.stringify(['editors', 'x']), p: '[]' }]), null)
  assert.equal(parseTabRows([row(WT, [chatTab]), { k: 42, p: '[]' }]), null)
  assert.equal(parseTabRows([row(WT, [chatTab]), 'not a row']), null)

  // A tab whose contentType this plugin recognises but which carries no usable `entityId` is a
  // store whose shape changed: taking the remaining rows would drop the sessions it holds.
  assert.equal(parseTabRows([row(WT, [chatTab, { contentType: 'agent-session' }])]), null)
  assert.equal(parseTabRows([row(WT, [{ contentType: 'terminal', entityId: 42 }])]), null)
  assert.equal(parseTabRows([row(WT, [{ contentType: 'agent-session', entityId: '' }])]), null)

  // A tab of another kind (an editor, a preview) is not this plugin's business and is skipped; a
  // non-object tab entry cannot name a session either, so it is skipped the same way.
  const tabs = parseTabRows([
    row(WT, [chatTab, { contentType: 'editor', entityId: 'file-1' }, { contentType: 'preview' }, null, 7])
  ])
  assert.ok(tabs)
  assert.deepEqual([...tabs.agentSessionIds], [CHAT])
  assert.equal(tabs.terminalIds.size, 0)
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

test('a terminal session is open by its terminal tab or by an agent-session tab holding its id', () => {
  const tabs: OpenTabs = {
    agentSessionIds: new Set([CHAT]),
    terminalIds: new Set([TERM])
  }
  assert.equal(tabStateOf({ terminalId: TERM, sessionId: 'other', orcaSessionId: null }, tabs), 'open')
  // No terminal tab, but the same conversation is open as an agent-session tab: still open.
  assert.equal(tabStateOf({ terminalId: 'term-other', sessionId: CHAT, orcaSessionId: null }, tabs), 'open')
  assert.equal(
    tabStateOf({ terminalId: 'term-other', sessionId: 'a', orcaSessionId: null, sessionIds: [CHAT] }, tabs),
    'open'
  )
  assert.equal(tabStateOf({ terminalId: 'term-other', sessionId: 'a', orcaSessionId: 'b' }, tabs), 'closed')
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

test('a chat with no id at all is unknown, not closed: nothing can prove its tab is gone', () => {
  const tabs: OpenTabs = { agentSessionIds: new Set([CHAT]), terminalIds: new Set() }
  assert.equal(tabStateOf({ terminalId: null, sessionId: null, orcaSessionId: null }, tabs), 'unknown')
  assert.equal(tabStateOf({ terminalId: null, sessionId: '', orcaSessionId: '' }, tabs), 'unknown')
})

test('a terminal session stays decidable without a session id: its terminalId is enough', () => {
  const tabs: OpenTabs = { agentSessionIds: new Set([CHAT]), terminalIds: new Set([TERM]) }
  assert.equal(tabStateOf({ terminalId: TERM, sessionId: null, orcaSessionId: null }, tabs), 'open')
  assert.equal(tabStateOf({ terminalId: 'term-other', sessionId: null, orcaSessionId: null }, tabs), 'closed')
})

test('every id the row carries counts: a tab on the canonical id closes the native-id row', () => {
  const tabs: OpenTabs = { agentSessionIds: new Set([CHAT]), terminalIds: new Set() }
  assert.equal(tabStateOf({ terminalId: null, sessionId: 'native-1', orcaSessionId: CHAT }, tabs), 'open')
  assert.equal(
    tabStateOf({ terminalId: null, sessionId: 'native-1', orcaSessionId: null, sessionIds: [CHAT] }, tabs),
    'open'
  )
})

test('sessionTabIds dedupes and drops empty ids', () => {
  assert.deepEqual(
    sessionTabIds({ terminalId: null, sessionId: 'a', orcaSessionId: 'a', sessionIds: ['b', null, '', 'a'] }),
    ['a', 'b']
  )
})