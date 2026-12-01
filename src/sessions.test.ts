import { assert, test } from 'orca/testing'
import type { SessionRow, SessionSnapshot } from './protocol'
import { describeReclaim, groupSessions, isReclaimSkip, selectDone, selectIdle } from './sessions'

function row(overrides: Partial<SessionRow> = {}): SessionRow {
  return {
    workspaceId: 'w1',
    workspaceName: '工作区一',
    workspaceKind: 'worktree',
    workspacePath: null,
    terminalId: 't1',
    title: 'Claude',
    agent: 'claude',
    state: 'done',
    stateKnown: true,
    stateStartedAt: 1000,
    sessionId: 'session-1',
    orcaSessionId: null,
    memoryBytes: null,
    process: null,
    matchedId: null,
    pairing: null,
    matchedPid: null,
    matchedPgid: null,
    processNote: null,
    tab: 'closed',
    ...overrides
  }
}

test('selectIdle keeps finished sessions with known state that have a terminal or a matched process', () => {
  const sessions = [
    row({ terminalId: 'done-1', sessionId: null }),
    row({ terminalId: null, sessionId: 'chat-1', process: 'running', matchedId: 'chat-1' }),
    // Even if sessionId is a file path (pi), having orcaSessionId lets it be closed.
    row({
      terminalId: null,
      sessionId: '/tmp/pi.jsonl',
      orcaSessionId: 'orca-pi-1',
      process: 'running',
      pairing: 'lease',
      matchedPid: 901,
      matchedPgid: 901
    }),
    // Ids exist but none matched: not a licence to guess, and nothing to signal.
    row({ terminalId: null, sessionId: 'chat-unknown', process: 'unknown' }),
    row({ terminalId: null, sessionId: null, process: 'stopped' }),
    row({ terminalId: 'working-1', state: 'working' }),
    row({ terminalId: null, sessionId: 'working-chat', process: 'running', state: 'working' }),
    // stateKnown: false must never be reclaimed even if state were done.
    row({ terminalId: null, sessionId: 'mem-only', stateKnown: false, process: 'running' }),
    row({ terminalId: 'other-workspace', workspaceId: 'w2' })
  ]
  assert.deepEqual(
    selectIdle(sessions).map((session) => `${session.terminalId}/${session.orcaSessionId ?? session.sessionId}`),
    ['done-1/null', 'null/chat-1', 'null/orca-pi-1', 'other-workspace/session-1']
  )
})

test('selectIdle covers every workspace and keeps out rows whose tab is open or unreadable', () => {
  const sessions = [
    row({ terminalId: 'wipe-1', tab: 'closed' }),
    row({ workspaceId: 'w2', workspaceName: '工作区二', terminalId: 'wipe-2', tab: 'closed' }),
    // Still open in Orca: a person is looking at it right now.
    row({ terminalId: 'still-open', tab: 'open' }),
    // The tab store could not be read: never guess.
    row({ terminalId: 'no-tabs', tab: 'unknown' }),
    row({ workspaceId: 'w2', terminalId: 'running-chat', tab: 'open', sessionId: 'chat-open' })
  ]
  assert.deepEqual(
    selectIdle(sessions).map((session) => session.terminalId),
    ['wipe-1', 'wipe-2']
  )
})

test('selectDone counts finished sessions of every workspace with known state and excludes stateKnown=false', () => {
  const sessions = [
    row({ terminalId: null, sessionId: 'chat-1', process: 'running' }),
    row({ terminalId: null, sessionId: 'chat-2', process: 'running', state: 'working' }),
    row({ terminalId: null, sessionId: 'chat-3', process: 'running', state: 'done', stateKnown: false }),
    row({ terminalId: 'done-1' }),
    row({ workspaceId: 'w2', workspaceName: '工作区二', terminalId: 'done-2', sessionId: 'done-2-row' })
  ]
  // The panel's 「空闲 X 个」 counts the whole machine, so selectDone does too.
  assert.deepEqual(
    selectDone(sessions).map((session) => session.sessionId),
    ['chat-1', 'session-1', 'done-2-row']
  )
  assert.deepEqual(
    selectIdle(sessions).map((session) => session.sessionId),
    ['chat-1', 'session-1', 'done-2-row']
  )
})

test('groupSessions puts the focused workspace first and drops empty ones', () => {
  const snapshot: SessionSnapshot = {
    workspaces: [
      { id: 'w1', name: '工作区一', kind: 'worktree', path: null, terminalCount: 2 },
      { id: 'w2', name: '工作区二', kind: 'folder', path: null, terminalCount: 1 },
      { id: 'w3', name: '工作区三', kind: 'folder', path: null, terminalCount: 0 }
    ],
    sessions: [
      row({ terminalId: 'a' }),
      row({ terminalId: 'b' }),
      row({ terminalId: null, workspaceId: 'w2', workspaceName: '工作区二' })
    ],
    currentWorkspaceId: 'w2',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }
  const groups = groupSessions(snapshot)
  assert.deepEqual(
    groups.map((group) => group.workspace.id),
    ['w2', 'w1']
  )
  assert.deepEqual(
    groups.map((group) => group.sessions.length),
    [1, 2]
  )
})

test('groupSessions puts focused first, then active, then workspaces with no running session', () => {
  const snapshot: SessionSnapshot = {
    workspaces: [
      { id: 'stopped-1', name: '已停一', kind: 'folder', path: null, terminalCount: 0 },
      { id: 'active-1', name: '运行一', kind: 'worktree', path: null, terminalCount: 1 },
      { id: 'stopped-2', name: '已停二', kind: 'folder', path: null, terminalCount: 0 },
      { id: 'focused-stopped', name: '当前停', kind: 'folder', path: null, terminalCount: 0 },
      { id: 'active-2', name: '运行二', kind: 'folder', path: null, terminalCount: 0 }
    ],
    sessions: [
      row({ workspaceId: 'stopped-1', terminalId: null, process: 'unknown' }),
      row({ workspaceId: 'active-1', terminalId: 't1', process: null }),
      row({ workspaceId: 'stopped-2', terminalId: null, process: 'stopped' }),
      row({ workspaceId: 'focused-stopped', terminalId: null, process: 'unknown' }),
      row({ workspaceId: 'active-2', terminalId: null, process: 'running' })
    ],
    currentWorkspaceId: 'focused-stopped',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }

  assert.deepEqual(
    groupSessions(snapshot).map((group) => group.workspace.id),
    ['focused-stopped', 'active-1', 'active-2', 'stopped-1', 'stopped-2']
  )
})

test('describeReclaim groups the selection by workspace, three titles each, and never lists an empty run', () => {
  const sessions = [
    row({ workspaceId: 'w1', workspaceName: '工作区一', terminalId: 'a', title: '甲' }),
    row({ workspaceId: 'w1', workspaceName: '工作区一', terminalId: 'b', title: '乙' }),
    row({ workspaceId: 'w1', workspaceName: '工作区一', terminalId: 'c', title: '丙' }),
    row({ workspaceId: 'w1', workspaceName: '工作区一', terminalId: 'd', title: '丁' }),
    row({ workspaceId: 'w2', workspaceName: '工作区二', terminalId: 'e', title: '戊' })
  ]
  const plan = describeReclaim(sessions)
  assert.equal(plan.groups.length, 2)
  assert.equal(plan.groups[0]?.text, '「工作区一」 「甲」「乙」「丙」 等 4 个')
  assert.equal(plan.groups[1]?.text, '「工作区二」 「戊」')
  assert.match(plan.headline, /5 个页签已关的空闲会话（共 2 个工作区）/)
  assert.match(plan.headline, /页签仍在 Orca 里打开的会话不会被回收/)

  const empty = describeReclaim([])
  assert.deepEqual(empty.groups, [])
  assert.equal(empty.headline, '没有可回收的空闲会话。')
})

test('a reclaim run skips tab and other-workspace refusals but stops on anything else', () => {
  // These three are limitations of the moment or of Orca, not failures of the machine.
  assert.equal(isReclaimSkip('tab_open'), true)
  assert.equal(isReclaimSkip('tab_unknown'), true)
  assert.equal(isReclaimSkip('terminal_other_workspace'), true)
  // Everything else (a broken ps, a lost group leadership, a missing handle) stops the batch.
  assert.equal(isReclaimSkip('not_group_leader'), false)
  assert.equal(isReclaimSkip('ps_failed'), false)
  assert.equal(isReclaimSkip('action_failed'), false)
  assert.equal(isReclaimSkip(undefined), false)
})
