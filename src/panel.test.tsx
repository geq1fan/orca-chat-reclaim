// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import {
  afterEach,
  assert,
  hostError,
  mockHost,
  mount,
  test,
  type TestPanel,
  type TreeSnapshot
} from 'orca/testing'
import type { CloseOutcome, SessionRow, SessionSnapshot } from './protocol'
import * as panel from './panel'

let view: TestPanel | undefined
afterEach(() => view?.unmount())

function row(overrides: Partial<SessionRow>): SessionRow {
  return {
    workspaceId: 'w1',
    workspaceName: '工作区一',
    workspaceKind: 'worktree',
    workspacePath: null,
    terminalId: 't1',
    title: 'Claude 一',
    agent: 'claude',
    state: 'done',
    stateKnown: true,
    stateStartedAt: Date.now() - 60_000,
    sessionId: 'session-t1',
    orcaSessionId: overrides.sessionId ?? 'session-t1',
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

function ok(input: {
  workspaceId: string
  sessionId?: string | null
  terminalId?: string | null
}): CloseOutcome {
  const outcome: CloseOutcome = {
    ok: true,
    workspaceId: input.workspaceId,
    sessionId: input.sessionId ?? null,
    how: input.terminalId ? 'terminal' : 'signal',
    dryRun: false
  }
  // Request answers are JSON: never include a field that would be undefined.
  if (input.terminalId) {
    outcome.terminalId = input.terminalId
  } else {
    outcome.pid = 900
    outcome.pgid = 900
  }
  return outcome
}

/** Storage the panel reads at mount: groups unfolded, and optionally the stopped rows shown. */
function stored(
  workspaces: string[],
  showStoppedRows = false
): { expandedGroups: Record<string, boolean>; showStopped?: boolean } {
  const expanded: Record<string, boolean> = {}
  for (const id of workspaces) expanded[id] = true
  return showStoppedRows ? { expandedGroups: expanded, showStopped: true } : { expandedGroups: expanded }
}

const snapshot: SessionSnapshot = {
  workspaces: [
    { id: 'w1', name: '工作区一', kind: 'worktree', path: null, terminalCount: 2 },
    { id: 'w2', name: '工作区二', kind: 'folder', path: null, terminalCount: 0 }
  ],
  sessions: [
    row({ terminalId: 't1', title: 'Claude 一', state: 'done' }),
    row({ terminalId: 't2', title: 'Claude 二', state: 'working' }),
    row({
      terminalId: 't3',
      title: 'Claude 三',
      workspaceId: 'w2',
      workspaceName: '工作区二',
      workspaceKind: 'folder',
      state: 'done'
    })
  ],
  currentWorkspaceId: 'w1',
  workspacesTruncated: false,
  failedWorkspaces: 0,
  tabsReadable: true,
  tabsError: null,
  recentOps: []
}

test('groups sessions by workspace and counts the idle ones across all workspaces', async () => {
  view = await mount(panel, {
    host: mockHost({ storage: stored(['w1', 'w2']), requests: { 'sessions.list': () => snapshot } })
  })

  assert.ok(view.find({ text: '工作区一' }))
  assert.ok(view.find({ text: '工作区二' }))
  assert.ok(view.find({ text: 'Claude 三' }))
  assert.ok(view.find({ text: /空闲 2 个 · 页签已关可回收 2 个/ }))
  assert.ok(view.find({ role: 'button', text: '回收空闲 (2)' }))
  // Only the finished session's close button is enabled; the working one is disabled.
  assert.deepEqual(
    view.findAll({ role: 'button', text: '关闭' }).map((button) => button.disabled),
    [false, true, false]
  )
  assert.deepEqual(view.errors, [])
})

test('a done chat with a lease-matched process passes its pid on close', async () => {
  const closed: { sessionId?: string | null; pid?: number | null }[] = []
  const chats: SessionSnapshot = {
    workspaces: [{ id: 'folder:1', name: '小小', kind: 'folder', path: null, terminalCount: 0 }],
    sessions: [
      row({
        workspaceId: 'folder:1',
        workspaceName: '小小',
        workspaceKind: 'folder',
        terminalId: null,
        title: '会话 39e65ad8',
        sessionId: '39e65ad8-b388-4e57-8d80-e3ad8dc791e8',
        orcaSessionId: '39e65ad8-b388-4e57-8d80-e3ad8dc791e8',
        pairing: 'lease',
        matchedPid: 900,
        matchedPgid: 900,
        process: 'running'
      })
    ],
    currentWorkspaceId: 'folder:1',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }
  view = await mount(panel, {
    host: mockHost({
      storage: stored(['folder:1']),
      requests: {
        'sessions.list': () => chats,
        'sessions.close': (input) => {
          closed.push({ sessionId: input.sessionId, pid: input.pid })
          return ok(input)
        }
      }
    })
  })

  assert.ok(view.find({ text: '会话 39e65ad8 · pid 900' }))
  assert.ok(view.find({ role: 'button', text: '关闭' }))
  assert.equal(view.find({ text: '无法关闭' }), null)
  assert.ok(view.find({ text: /空闲 1 个 · 页签已关可回收 1 个/ }))

  await view.press({ role: 'button', text: '关闭' })
  assert.deepEqual(closed, [])
  await view.press({ role: 'button', text: '确认关闭' })

  assert.deepEqual(closed, [{ sessionId: '39e65ad8-b388-4e57-8d80-e3ad8dc791e8', pid: 900 }])
  assert.ok(view.find({ text: '已关闭「会话 39e65ad8」。' }))
  assert.deepEqual(view.errors, [])
})

test('a done session with no terminal and no session id cannot be closed', async () => {
  const orphan: SessionSnapshot = {
    workspaces: [{ id: 'w1', name: '工作区一', kind: 'worktree', path: null, terminalCount: 0 }],
    sessions: [row({ terminalId: null, sessionId: null, orcaSessionId: null, title: '无句柄会话', process: 'stopped' })],
    currentWorkspaceId: 'w1',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }
  view = await mount(panel, {
    host: mockHost({ storage: stored(['w1'], true), requests: { 'sessions.list': () => orphan } })
  })

  assert.equal(view.find({ role: 'button', text: '未运行' })?.disabled, true)
  assert.ok(view.find({ text: /空闲 1 个 · 页签已关可回收 0 个/ }))
  assert.deepEqual(view.errors, [])
})

test('closes a session only after the second press', async () => {
  const closed: string[] = []
  view = await mount(panel, {
    host: mockHost({
      storage: stored(['w1', 'w2']),
      requests: {
        'sessions.list': () => snapshot,
        'sessions.close': (input) => {
          closed.push(input.terminalId ?? '')
          return ok(input)
        }
      }
    })
  })

  const closeButtons = view.findAll({ role: 'button', text: '关闭' })
  assert.equal(closeButtons.length, 3)

  await view.press(closeButtons[0])
  assert.deepEqual(closed, [])
  assert.ok(view.find({ role: 'button', text: '确认关闭' }))

  await view.press({ role: 'button', text: '确认关闭' })
  assert.deepEqual(closed, ['t1'])
  assert.ok(view.find({ text: '已关闭「Claude 一」。' }))
  assert.deepEqual(view.refusals, [])
})

test('reclaim covers every workspace and lists them before closing', async () => {
  const reclaimed: string[] = []
  view = await mount(panel, {
    host: mockHost({
      storage: stored(['w1', 'w2']),
      requests: {
        'sessions.list': () => snapshot,
        'sessions.reclaim': () => {
          reclaimed.push('all')
          return {
            outcomes: [ok({ workspaceId: 'w1', terminalId: 't1' })],
            stoppedAtFailure: false
          }
        }
      }
    })
  })

  await view.press({ role: 'button', text: '回收空闲 (2)' })
  assert.deepEqual(reclaimed, [])
  assert.ok(view.find({ text: /将关闭全部工作区里 2 个页签已关的空闲会话（共 2 个工作区）/ }))
  assert.ok(view.find({ text: /「工作区一」 「Claude 一」/ }))
  assert.ok(view.find({ text: /「工作区二」 「Claude 三」/ }))

  await view.press({ role: 'button', text: '确认关闭 2 个' })
  assert.deepEqual(reclaimed, ['all'])
  assert.ok(view.find({ text: '回收完成：已关闭 1 个空闲会话。' }))
})

test('reclaim reports a terminal in another workspace as skipped, not as an interrupted batch', async () => {
  view = await mount(panel, {
    host: mockHost({
      storage: stored(['w1', 'w2']),
      requests: {
        'sessions.list': () => snapshot,
        'sessions.reclaim': () => ({
          outcomes: [
            {
              ok: false,
              workspaceId: 'w1',
              sessionId: 'session-t1',
              how: null,
              dryRun: false,
              code: 'terminal_other_workspace',
              message: '这个终端在别的工作区，Orca 只允许关闭当前活动工作区的终端：切到该工作区再回收',
              terminalId: 't1'
            },
            ok({ workspaceId: 'w2', terminalId: 't3' })
          ],
          stoppedAtFailure: false
        })
      }
    })
  })

  await view.press({ role: 'button', text: '回收空闲 (2)' })
  await view.press({ role: 'button', text: '确认关闭 2 个' })

  // The batch finished; the other workspace's terminal is reported separately, never as 中断.
  assert.equal(view.find({ text: /回收中断/ }), null)
  assert.ok(view.find({ text: /回收完成：已关闭 1 个空闲会话。另有 1 个未回收：终端在别的工作区/ }))
  assert.ok(view.find({ text: /跳过：这个终端在别的工作区/ }))
  assert.deepEqual(view.errors, [])
})

const oneRow: SessionSnapshot = {
  workspaces: [{ id: 'folder:1', name: '小小', kind: 'folder', path: null, terminalCount: 0 }],
  sessions: [
    row({
      workspaceId: 'folder:1',
      workspaceName: '小小',
      workspaceKind: 'folder',
      terminalId: null,
      title: 'Home',
      sessionId: '0039c0b8-1f6a-4b0e-a5fc-70a1a4b9d3ee',
      orcaSessionId: '0039c0b8-1f6a-4b0e-a5fc-70a1a4b9d3ee',
      process: 'running',
      pairing: 'lease',
      matchedPid: 23646,
      matchedPgid: 23646,
      tab: 'open'
    })
  ],
  currentWorkspaceId: 'folder:1',
  workspacesTruncated: false,
  failedWorkspaces: 0,
  tabsReadable: true,
  tabsError: null,
  recentOps: []
}

test('a row whose tab is still open shows the badge, greys close, and stays out of reclaim', async () => {
  view = await mount(panel, {
    host: mockHost({ storage: stored(['folder:1'], true), requests: { 'sessions.list': () => oneRow } })
  })

  assert.ok(view.find({ text: '页签打开' }))
  const btn = view.find({ role: 'button', text: '页签打开' })
  assert.equal(btn?.disabled, true)
  assert.equal(btn?.props.tooltip, '页签仍在 Orca 中打开，先在 Orca 里关掉它的页签，再点刷新')
  assert.ok(view.find({ text: /页签已关可回收 0 个/ }))
  assert.equal(view.find({ role: 'button', text: '回收空闲' })?.disabled, true)
  assert.deepEqual(view.errors, [])
})

test('an unreadable tab store shows the banner and disables every close and reclaim', async () => {
  const unreadable: SessionSnapshot = {
    ...oneRow,
    sessions: [
      row({
        workspaceId: 'folder:1',
        workspaceName: '小小',
        workspaceKind: 'folder',
        terminalId: null,
        title: 'Home',
        sessionId: '0039c0b8-1f6a-4b0e-a5fc-70a1a4b9d3ee',
        orcaSessionId: '0039c0b8-1f6a-4b0e-a5fc-70a1a4b9d3ee',
        process: 'running',
        pairing: 'lease',
        matchedPid: 23646,
        matchedPgid: 23646,
        tab: 'unknown'
      })
    ],
    tabsReadable: false,
    tabsError: '页签表没有返回任何行，无法判断哪些页签还开着'
  }
  view = await mount(panel, {
    host: mockHost({ storage: stored(['folder:1'], true), requests: { 'sessions.list': () => unreadable } })
  })

  assert.ok(
    view.find({
      text: /页签状态不可读：页签表没有返回任何行，无法判断哪些页签还开着。为避免误关正在查看的会话，关闭与回收已停用。/
    })
  )
  assert.ok(view.find({ text: '页签未知' }))
  assert.equal(view.find({ role: 'button', text: '页签未知' })?.disabled, true)
  assert.equal(view.find({ role: 'button', text: '回收空闲' })?.disabled, true)
  assert.deepEqual(view.errors, [])
})

test('a single-row close sends the canonical id and workspace path, like reclaim does', async () => {
  const sent: Record<string, unknown>[] = []
  const one: SessionSnapshot = {
    workspaces: [{ id: 'folder:1', name: '小小', kind: 'folder', path: '/tmp/bot', terminalCount: 0 }],
    sessions: [
      row({
        workspaceId: 'folder:1',
        workspaceName: '小小',
        workspaceKind: 'folder',
        workspacePath: '/tmp/bot',
        terminalId: null,
        sessionId: '/tmp/pi.jsonl',
        orcaSessionId: 'orca-pi-1',
        process: 'running',
        pairing: 'lease',
        matchedPid: 900,
        matchedPgid: 900
      })
    ],
    currentWorkspaceId: 'folder:1',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }
  view = await mount(panel, {
    host: mockHost({
      storage: stored(['folder:1'], true),
      requests: {
        'sessions.list': () => one,
        'sessions.close': (input) => {
          sent.push(input as Record<string, unknown>)
          return ok(input)
        }
      }
    })
  })

  await view.press({ role: 'button', text: '关闭' })
  await view.press({ role: 'button', text: '确认关闭' })

  assert.deepEqual(sent, [
    {
      workspaceId: 'folder:1',
      sessionId: '/tmp/pi.jsonl',
      orcaSessionId: 'orca-pi-1',
      workspacePath: '/tmp/bot',
      terminalId: null,
      pid: 900
    }
  ])
  assert.deepEqual(view.errors, [])
})

test('shows the host error when a close is refused', async () => {
  view = await mount(panel, {
    host: mockHost({
      storage: stored(['w1', 'w2']),
      requests: {
        'sessions.list': () => snapshot,
        'sessions.close': () => {
          throw hostError('action_failed', 'terminal is not in the focused workspace')
        }
      }
    })
  })

  await view.press(view.findAll({ role: 'button', text: '关闭' })[0])
  await view.press({ role: 'button', text: '确认关闭' })

  assert.ok(
    view.find({ text: '关闭失败：terminal is not in the focused workspace（action_failed）' })
  )
  assert.deepEqual(view.errors, [])
})

test('shows the recent operations log', async () => {
  const withOps: SessionSnapshot = {
    ...snapshot,
    recentOps: [
      {
        at: Date.now() - 60_000,
        ok: true,
        dryRun: false,
        kind: 'signal',
        title: '会话 39e65ad8',
        sessionId: '39e65ad8-b388-4e57-8d80-e3ad8dc791e8',
        terminalId: null,
        sessionUuid: '39e65ad8-b388-4e57-8d80-e3ad8dc791e8',
        pid: 900,
        pgid: 900,
        message: null
      }
    ]
  }
  view = await mount(panel, {
    host: mockHost({ storage: stored(['w1', 'w2']), requests: { 'sessions.list': () => withOps } })
  })

  assert.ok(view.find({ text: /最近操作 \(1\)/ }))
  assert.deepEqual(view.errors, [])
})

test('a done chat whose process is unknown is greyed and shows its reason in tooltip', async () => {
  const exited: SessionSnapshot = {
    workspaces: [{ id: 'folder:1', name: '小小', kind: 'folder', path: null, terminalCount: 0 }],
    sessions: [
      row({
        workspaceId: 'folder:1',
        workspaceName: '小小',
        workspaceKind: 'folder',
        terminalId: null,
        title: '会话 1d5698f7',
        sessionId: '1d5698f7-3890-4fa9-be15-b096359f32d9',
        orcaSessionId: '1d5698f7-3890-4fa9-be15-b096359f32d9',
        process: 'unknown',
        processNote: '会话租约状态为 conflicted，无法确认进程状态'
      })
    ],
    currentWorkspaceId: 'folder:1',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }
  view = await mount(panel, {
    host: mockHost({ storage: stored(['folder:1'], true), requests: { 'sessions.list': () => exited } })
  })

  const btn = view.find({ role: 'button', text: '无法判定' })
  assert.equal(btn?.disabled, true)
  assert.match(String(btn?.props.tooltip), /conflicted/)
  assert.ok(view.find({ text: /可回收 0 个/ }))
  assert.deepEqual(view.errors, [])
})

test('a pi row with a .jsonl path never slices /Users/z and formats memoryBytes with canonical orcaSessionId', async () => {
  const piSnap: SessionSnapshot = {
    workspaces: [{ id: 'folder:1', name: '小小', kind: 'folder', path: null, terminalCount: 0 }],
    sessions: [
      row({
        workspaceId: 'folder:1',
        workspaceName: '小小',
        workspaceKind: 'folder',
        terminalId: null,
        title: 'Orca 聊天窗打开 pi 不加载插件解法',
        agent: 'pi',
        sessionId: '/Users/zyb/.pi/agent/sessions/--Users-zyb-.orca-bots-bot--/2026-11-26_01a216f3.jsonl',
        orcaSessionId: '3bfdeb92-fe24-4ebb-8bc2-4a73334cf2e3',
        memoryBytes: 237373592,
        process: 'running',
        pairing: 'lease',
        matchedPid: 87863,
        matchedPgid: 87863,
        processNote: '租约精确匹配 pid 87863（pgid 87863 · startTime 1795681796000）'
      })
    ],
    currentWorkspaceId: 'folder:1',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }
  view = await mount(panel, {
    host: mockHost({ storage: stored(['folder:1'], true), requests: { 'sessions.list': () => piSnap } })
  })

  assert.equal(view.find({ text: /\/Users\// }), null)
  assert.ok(view.find({ text: '会话 3bfdeb92 · 226 MB' }))
  assert.ok(
    String(view.find({ role: 'button', text: '关闭' })?.props.tooltip).includes('租约精确匹配 pid 87863')
  )
  assert.equal(view.find({ role: 'button', text: '关闭' })?.disabled, false)
  assert.deepEqual(view.errors, [])
})

test('a stateKnown=false memory-only row disables close with explicit tooltip and stays out of reclaim', async () => {
  const memOnly: SessionSnapshot = {
    workspaces: [{ id: 'folder:1', name: '小小', kind: 'folder', path: null, terminalCount: 0 }],
    sessions: [
      row({
        workspaceId: 'folder:1',
        workspaceName: '小小',
        workspaceKind: 'folder',
        terminalId: null,
        title: '资源管理器遗漏工作区会话',
        agent: 'antigravity',
        state: 'done',
        stateKnown: false,
        stateStartedAt: 0,
        sessionId: 'de053e0e-d00b-4686-bb88-39bea11d4a8f',
        orcaSessionId: 'de053e0e-d00b-4686-bb88-39bea11d4a8f',
        memoryBytes: 303012416,
        process: 'running',
        pairing: 'lease',
        matchedPid: 56876,
        matchedPgid: 56876
      })
    ],
    currentWorkspaceId: 'folder:1',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }
  view = await mount(panel, {
    host: mockHost({ storage: stored(['folder:1'], true), requests: { 'sessions.list': () => memOnly } })
  })

  assert.ok(view.find({ text: '运行中' }))
  assert.ok(view.find({ text: '状态未知' }))
  const btn = view.find({ role: 'button', text: '状态未知' })
  assert.equal(btn?.disabled, true)
  assert.equal(btn?.props.tooltip, '未从 Orca 获取到会话空闲状态，暂不可关闭')
  assert.ok(view.find({ text: /空闲 0 个 · 页签已关可回收 0 个/ }))
  assert.equal(view.find({ role: 'button', text: '回收空闲' })?.disabled, true)
  assert.deepEqual(view.errors, [])
})

/** Text leaves of a drawn subtree, in reading order; blank leaves are not fields. */
function treeLeaves(node: TreeSnapshot | string, out: string[] = []): string[] {
  if (typeof node === 'string') {
    if (node.trim() !== '') out.push(node.trim())
    return out
  }
  for (const child of node.children ?? []) treeLeaves(child, out)
  return out
}

/** The innermost drawn box that holds both the row's title and its close button. */
function rowLeaves(view: TestPanel, title: string): string[] {
  const tree = view.tree()
  if (tree === null || typeof tree === 'string') return []
  let found: TreeSnapshot | null = null
  const visit = (node: TreeSnapshot): void => {
    const text = treeLeaves(node).join(' ')
    if (text.includes(title) && text.includes('关闭')) found = node
    for (const child of node.children ?? []) {
      if (typeof child !== 'string') visit(child)
    }
  }
  visit(tree)
  return found === null ? [] : treeLeaves(found)
}

test('a claude row and a pi lease row draw the same fields in the same order', async () => {
  const both: SessionSnapshot = {
    workspaces: [{ id: 'folder:1', name: '小小', kind: 'folder', path: null, terminalCount: 0 }],
    sessions: [
      row({
        workspaceId: 'folder:1',
        workspaceName: '小小',
        workspaceKind: 'folder',
        terminalId: null,
        title: '有 id 的 claude 行',
        sessionId: '39e65ad8-b388-4e57-8d80-e3ad8dc791e8',
        orcaSessionId: '39e65ad8-b388-4e57-8d80-e3ad8dc791e8',
        matchedId: '39e65ad8-b388-4e57-8d80-e3ad8dc791e8',
        memoryBytes: 583727216,
        pairing: 'lease',
        matchedPid: 20822,
        matchedPgid: 20822,
        process: 'running'
      }),
      row({
        workspaceId: 'folder:1',
        workspaceName: '小小',
        workspaceKind: 'folder',
        terminalId: null,
        title: 'pi 的 lease 行',
        agent: 'pi',
        sessionId: '/Users/zyb/.pi/agent/sessions/--Users-zyb--/pi.jsonl',
        orcaSessionId: '3bfdeb92-fe24-4ebb-8bc2-4a73334cf2e3',
        memoryBytes: 237373592,
        pairing: 'lease',
        matchedPid: 87863,
        matchedPgid: 87863,
        process: 'running',
        processNote: '租约精确匹配 pid 87863（pgid 87863 · startTime 1795681796000）'
      })
    ],
    currentWorkspaceId: 'folder:1',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }
  view = await mount(panel, {
    host: mockHost({ storage: stored(['folder:1'], true), requests: { 'sessions.list': () => both } })
  })

  const claudeLeaves = rowLeaves(view, '有 id 的 claude 行')
  const piLeaves = rowLeaves(view, 'pi 的 lease 行')
  const slots = (leaves: string[]): string[] =>
    leaves.map((text, index) => {
      if (index === 0) return 'title'
      if (index === 1) return 'badge'
      if (index === 2) return 'agent'
      if (index === leaves.length - 1) return 'close'
      if (text === '·') return 'separator'
      if (text === '已空闲' || text === '状态持续') return 'duration'
      return 'handle'
    })
  assert.equal(claudeLeaves.length, 8)
  assert.equal(piLeaves.length, 8)
  assert.deepEqual(slots(claudeLeaves), slots(piLeaves))
  assert.equal(claudeLeaves[6], '会话 39e65ad8 · 557 MB')
  assert.equal(piLeaves[6], '会话 3bfdeb92 · 226 MB')
  assert.equal(piLeaves.some((text) => text.includes('租约精确匹配')), false)
  assert.ok(
    String(view.findAll({ role: 'button', text: '关闭' })[1]?.props.tooltip).includes(
      '租约精确匹配 pid 87863'
    )
  )
  assert.deepEqual(view.errors, [])
})

test('a refused close leaves its reason in the row itself', async () => {
  view = await mount(panel, {
    host: mockHost({
      storage: stored(['w1', 'w2']),
      requests: {
        'sessions.list': () => snapshot,
        'sessions.close': () => {
          throw hostError('action_failed', '没有找到运行中的进程')
        }
      }
    })
  })

  await view.press(view.findAll({ role: 'button', text: '关闭' })[0])
  await view.press({ role: 'button', text: '确认关闭' })

  assert.ok(view.find({ text: '关闭失败：没有找到运行中的进程（action_failed）' }))
  assert.deepEqual(view.errors, [])
})

test('shows the chat title above the session id, truncating a long one', async () => {
  const longTitle = '关闭没反应：进程是 --session-id 启动的，插件只认 --resume 所以要改匹配逻辑'
  const titled: SessionSnapshot = {
    workspaces: [{ id: 'folder:1', name: '小小', kind: 'folder', path: null, terminalCount: 0 }],
    sessions: [
      row({
        workspaceId: 'folder:1',
        workspaceName: '小小',
        workspaceKind: 'folder',
        terminalId: null,
        title: 'Took over 错题本三期',
        sessionId: '39e65ad8-b388-4e57-8d80-e3ad8dc791e8',
        orcaSessionId: '39e65ad8-b388-4e57-8d80-e3ad8dc791e8',
        process: 'running'
      }),
      row({
        workspaceId: 'folder:1',
        workspaceName: '小小',
        workspaceKind: 'folder',
        terminalId: null,
        title: longTitle,
        sessionId: '1d5698f7-3890-4fa9-be15-b096359f32d9',
        orcaSessionId: '1d5698f7-3890-4fa9-be15-b096359f32d9',
        process: 'unknown'
      })
    ],
    currentWorkspaceId: 'folder:1',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }
  view = await mount(panel, {
    host: mockHost({ storage: stored(['folder:1'], true), requests: { 'sessions.list': () => titled } })
  })

  assert.ok(view.find({ text: 'Took over 错题本三期' }))
  assert.ok(view.find({ text: '会话 39e65ad8' }))
  assert.ok(view.find({ text: `${longTitle.slice(0, 40)}…` }))
  assert.deepEqual(view.errors, [])
})

test('a chat with a live process reads 空闲, and every finished one is reclaimable', async () => {
  const live: SessionSnapshot = {
    workspaces: [{ id: 'folder:1', name: '小小', kind: 'folder', path: null, terminalCount: 0 }],
    sessions: [
      row({
        workspaceId: 'folder:1',
        workspaceName: '小小',
        workspaceKind: 'folder',
        terminalId: null,
        title: 'Took over 错题本三期',
        sessionId: '39e65ad8-b388-4e57-8d80-e3ad8dc791e8',
        orcaSessionId: '39e65ad8-b388-4e57-8d80-e3ad8dc791e8',
        stateStartedAt: Date.now() - 60_000,
        process: 'running'
      }),
      row({
        workspaceId: 'folder:1',
        workspaceName: '小小',
        workspaceKind: 'folder',
        terminalId: null,
        title: '每日记忆维护 run 5',
        sessionId: '1d5698f7-3890-4fa9-be15-b096359f32d9',
        orcaSessionId: '1d5698f7-3890-4fa9-be15-b096359f32d9',
        stateStartedAt: Date.now() - 3_600_000,
        process: 'running'
      })
    ],
    currentWorkspaceId: 'folder:1',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }
  view = await mount(panel, {
    host: mockHost({ storage: stored(['folder:1']), requests: { 'sessions.list': () => live } })
  })

  assert.equal(view.findAll({ text: '空闲' }).length >= 2, true)
  assert.ok(view.find({ role: 'button', text: '回收空闲 (2)' }))

  await view.press({ role: 'button', text: '回收空闲 (2)' })
  assert.ok(view.find({ text: /「小小」 「Took over 错题本三期」「每日记忆维护 run 5」/ }))
  assert.deepEqual(view.errors, [])
})

const mixed: SessionSnapshot = {
  workspaces: [{ id: 'folder:9', name: '小小', kind: 'folder', path: null, terminalCount: 0 }],
  tabsReadable: true,
  tabsError: null,
  sessions: [
    row({
      workspaceId: 'folder:9',
      workspaceName: '小小',
      workspaceKind: 'folder',
      terminalId: null,
      title: 'Home',
      sessionId: 'home-provider',
      orcaSessionId: 'home-provider',
      process: 'running'
    }),
    row({
      workspaceId: 'folder:9',
      workspaceName: '小小',
      workspaceKind: 'folder',
      terminalId: null,
      title: '正在跑的另一条',
      sessionId: 'busy-provider',
      orcaSessionId: 'busy-provider',
      state: 'working',
      process: 'running'
    }),
    row({
      workspaceId: 'folder:9',
      workspaceName: '小小',
      workspaceKind: 'folder',
      terminalId: null,
      title: '未运行的那条',
      sessionId: null,
      orcaSessionId: null,
      process: 'stopped'
    })
  ],
  currentWorkspaceId: 'folder:9',
  workspacesTruncated: false,
  failedWorkspaces: 0,
  recentOps: []
}

test('groups start folded, and unfolding one is remembered', async () => {
  view = await mount(panel, {
    host: mockHost({ requests: { 'sessions.list': () => mixed } })
  })

  assert.equal(view.find({ text: 'Home' }), null)
  assert.ok(view.find({ text: /在运行 2 · 未运行 1/ }))
  assert.ok(view.find({ text: 'Orca 会话 3 条 · 匹配到进程 2 条' }))
  assert.ok(view.find({ text: /其余 1 条已确认未运行已隐藏/ }))

  await view.press({ role: 'button', text: '小小' })
  assert.ok(view.find({ text: 'Home' }))
  assert.equal(view.find({ text: '未运行的那条' }), null)
  assert.deepEqual(view.persisted.storage.expandedGroups, { 'folder:9': true })
  assert.deepEqual(view.errors, [])
})

test('the 显示无进程 switch shows stopped rows and remembers its state', async () => {
  view = await mount(panel, {
    host: mockHost({
      storage: stored(['folder:9']),
      requests: { 'sessions.list': () => mixed }
    })
  })

  assert.ok(view.find({ text: 'Home' }))
  assert.equal(view.find({ text: '未运行的那条' }), null)
  assert.ok(view.find({ text: /其余 1 条已确认未运行已隐藏/ }))

  await view.toggle({ label: '显示无进程 (1)' })

  assert.ok(view.find({ text: '未运行的那条' }))
  assert.equal(view.persisted.storage.showStopped, true)
  assert.ok(view.find({ text: /其余 1 条已确认未运行（已显示）/ }))
  assert.deepEqual(view.errors, [])
})

test('workspaces with only unmatched sessions stay hidden until 显示无进程 is toggled on', async () => {
  const withStoppedGroup: SessionSnapshot = {
    workspaces: [
      { id: 'w-active', name: '运行工作区', kind: 'worktree', path: null, terminalCount: 1 },
      { id: 'w-stopped', name: '纯休眠工作区', kind: 'folder', path: null, terminalCount: 0 }
    ],
    sessions: [
      row({ workspaceId: 'w-active', workspaceName: '运行工作区', terminalId: 't1', title: 'Live' }),
      row({
        workspaceId: 'w-stopped',
        workspaceName: '纯休眠工作区',
        workspaceKind: 'folder',
        terminalId: null,
        sessionId: null,
        orcaSessionId: null,
        title: 'Stopped only',
        process: 'stopped'
      })
    ],
    currentWorkspaceId: 'w-active',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }
  view = await mount(panel, {
    host: mockHost({ requests: { 'sessions.list': () => withStoppedGroup } })
  })

  assert.ok(view.find({ text: '运行工作区' }))
  assert.equal(view.find({ text: '纯休眠工作区' }), null)

  await view.toggle({ label: '显示无进程 (1)' })

  assert.ok(view.find({ text: '纯休眠工作区' }))
  assert.deepEqual(view.errors, [])
})

test('shows an actionable empty state when all sessions are stopped and hidden', async () => {
  const allStopped: SessionSnapshot = {
    workspaces: [{ id: 'w-stopped', name: '纯休眠工作区', kind: 'folder', path: null, terminalCount: 0 }],
    sessions: [
      row({
        workspaceId: 'w-stopped',
        workspaceName: '纯休眠工作区',
        workspaceKind: 'folder',
        terminalId: null,
        sessionId: null,
        orcaSessionId: null,
        title: '休眠会话',
        process: 'stopped'
      })
    ],
    currentWorkspaceId: 'w-stopped',
    workspacesTruncated: false,
    failedWorkspaces: 0,
    tabsReadable: true,
    tabsError: null,
    recentOps: []
  }
  view = await mount(panel, {
    host: mockHost({ requests: { 'sessions.list': () => allStopped } })
  })

  assert.ok(view.find({ label: '没有正在运行的会话' }))
  await view.press({ role: 'button', text: '显示无进程 (1)' })

  assert.ok(view.find({ text: '纯休眠工作区' }))
  assert.equal(view.persisted.storage.showStopped, true)
  assert.deepEqual(view.errors, [])
})

test('the reconciliation line says how many sessions matched a process', async () => {
  view = await mount(panel, {
    host: mockHost({
      storage: stored(['folder:9']),
      requests: { 'sessions.list': () => mixed }
    })
  })

  assert.ok(view.find({ text: 'Orca 会话 3 条 · 匹配到进程 2 条' }))
  assert.ok(view.find({ text: /其余 1 条已确认未运行/ }))
  assert.equal(view.find({ text: '当前会话' }), null)
  assert.deepEqual(view.errors, [])
})

test('cancelling inline close confirmation dismisses it without closing', async () => {
  const closed: string[] = []
  view = await mount(panel, {
    host: mockHost({
      storage: stored(['w1']),
      requests: {
        'sessions.list': () => snapshot,
        'sessions.close': (input) => {
          closed.push(input.terminalId ?? '')
          return ok(input)
        }
      }
    })
  })

  await view.press(view.findAll({ role: 'button', text: '关闭' })[0])
  assert.ok(view.find({ role: 'button', text: '确认关闭' }))
  assert.ok(view.find({ role: 'button', text: '取消' }))

  await view.press({ role: 'button', text: '取消' })
  assert.equal(view.find({ role: 'button', text: '确认关闭' }), null)
  assert.deepEqual(closed, [])
  assert.deepEqual(view.errors, [])
})
