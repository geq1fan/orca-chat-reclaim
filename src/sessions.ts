import type { SessionRow, SessionSnapshot, WorkspaceRow } from './protocol'

/** Every session on the machine known to have finished, whatever runs it and in which workspace. */
export function selectDone(sessions: readonly SessionRow[]): SessionRow[] {
  return sessions.filter((session) => session.stateKnown && session.state === 'done')
}

/** Whether this row has a live thing to close: a terminal, or a matched agent process. */
export function isRunning(session: SessionRow): boolean {
  return session.terminalId !== null || session.process === 'running'
}

/**
 * Sessions this plugin may close at all: finished with known `done` state, and addressable — a
 * terminal, or a chat verified via lease / CLI id.
 */
export function isClosable(session: SessionRow): boolean {
  return (
    session.stateKnown &&
    session.state === 'done' &&
    isRunning(session) &&
    (session.terminalId !== null || session.sessionId !== null || session.orcaSessionId !== null)
  )
}

/**
 * What 「回收空闲」 closes across every workspace: closable sessions whose tab is already closed in
 * Orca. Working sessions, `stateKnown: false` memory-only rows, sessions whose tab is still open,
 * and rows whose tab state is unreadable are never selected.
 */
export function selectIdle(sessions: readonly SessionRow[]): SessionRow[] {
  return selectDone(sessions).filter((session) => isClosable(session) && session.tab === 'closed')
}

export type SessionGroup = { workspace: WorkspaceRow; sessions: SessionRow[] }

/**
 * Refusal codes that say nothing about the rest of a reclaim batch, so the run skips that one
 * session and keeps going: its tab opened again between the snapshot and the close, the tab store
 * went unreadable, or its terminal lives in another workspace (Orca only closes terminals of the
 * focused workspace). Any other refusal stops the batch instead of failing it once per session.
 */
export const RECLAIM_SKIP_CODES = ['tab_open', 'tab_unknown', 'terminal_other_workspace'] as const

export function isReclaimSkip(code: string | undefined): boolean {
  return code !== undefined && (RECLAIM_SKIP_CODES as readonly string[]).includes(code)
}

/**
 * Sessions grouped by workspace: focused workspace first, then workspaces with at least one
 * running session, then stopped-only workspaces, preserving `workspace.list` order within each
 * bucket; empty ones drop out.
 */
export function groupSessions(snapshot: SessionSnapshot): SessionGroup[] {
  const byWorkspace = new Map<string, SessionRow[]>()
  for (const session of snapshot.sessions) {
    const rows = byWorkspace.get(session.workspaceId)
    if (rows) rows.push(session)
    else byWorkspace.set(session.workspaceId, [session])
  }
  let focused: SessionGroup | null = null
  const active: SessionGroup[] = []
  const stoppedOnly: SessionGroup[] = []
  for (const workspace of snapshot.workspaces) {
    const sessions = byWorkspace.get(workspace.id)
    if (!sessions) continue
    const group: SessionGroup = { workspace, sessions }
    if (workspace.id === snapshot.currentWorkspaceId) {
      focused = group
    } else if (sessions.some(isRunning)) {
      active.push(group)
    } else {
      stoppedOnly.push(group)
    }
  }
  return focused ? [focused, ...active, ...stoppedOnly] : [...active, ...stoppedOnly]
}
/** 「回收空闲」 preview: one group per workspace, at most three titles each, the rest counted. */
export type ReclaimPlan = {
  headline: string
  groups: { workspaceName: string; text: string }[]
}

function quoteTitle(title: string): string {
  return `「${title.length > 20 ? `${title.slice(0, 20)}…` : title}」`
}

/**
 * The wording of the reclaim confirmation, built from the selection rather than the list so it
 * cannot promise a session that the worker would refuse.
 */
export function describeReclaim(idle: readonly SessionRow[]): ReclaimPlan {
  const order: string[] = []
  const byWorkspace = new Map<string, { name: string; titles: string[] }>()
  for (const session of idle) {
    const entry = byWorkspace.get(session.workspaceId)
    if (entry) entry.titles.push(session.title)
    else {
      order.push(session.workspaceId)
      byWorkspace.set(session.workspaceId, { name: session.workspaceName, titles: [session.title] })
    }
  }
  const groups = order.map((id) => {
    const entry = byWorkspace.get(id)
    const name = entry?.name ?? id
    const titles = entry?.titles ?? []
    const shown = titles.slice(0, 3).map(quoteTitle).join('')
    const more = titles.length > 3 ? ` 等 ${titles.length} 个` : ''
    const shortName = name.length > 20 ? `${name.slice(0, 20)}…` : name
    return { workspaceName: name, text: `「${shortName}」 ${shown}${more}` }
  })
  const headline =
    idle.length === 0
      ? '没有可回收的空闲会话。'
      : `将关闭全部工作区里 ${idle.length} 个页签已关的空闲会话（共 ${groups.length} 个工作区）：chat 会话按会话租约与进程启动时间核验后向进程组发 SIGTERM，进程会随之结束，无法撤销。带终端的会话只有终端在当前活动工作区时才会关闭，其他工作区的需先切到该工作区再回收。页签仍在 Orca 里打开的会话不会被回收。`
  return { headline, groups }
}
