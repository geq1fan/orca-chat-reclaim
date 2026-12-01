// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'

/**
 * Whether the session still has a tab open in Orca, read from the active profile's tab store at the
 * moment of the last refresh. `unknown` means that store could not be read; nothing is closed then.
 */
export type TabState = 'open' | 'closed' | 'unknown'

/** What Orca's session lease and `ps` say about a chat session's process; see `SessionRow.process`. */
export type ProcessState = 'running' | 'unknown' | 'stopped'

/** One agent session as `agents.list` / `diagnostics.memory` reports it, tagged with its workspace. */
export type SessionRow = {
  workspaceId: string
  workspaceName: string
  workspaceKind: 'worktree' | 'folder'
  /** The workspace directory, used to narrow its session records (as the snapshot does). */
  workspacePath: string | null
  /**
   * The terminal that runs the session. Chat sessions are structured agent sessions, not
   * terminals: Orca reports `null` for them, and `terminal.close` cannot address them.
   */
  terminalId: string | null
  title: string
  agent: string
  state: AgentState
  /**
   * True when `agents.list` reported the session's live state; false when the session appeared
   * only in `orca diagnostics memory` (e.g. `agents.list` omitted or failed for its workspace),
   * in which case close actions stay disabled to avoid killing an active session blindly.
   */
  stateKnown: boolean
  stateStartedAt: number
  sessionId: string | null
  /** Canonical Orca `session_id` UUID when known; never a filesystem path. */
  orcaSessionId: string | null
  /** Memory usage in bytes reported by `orca diagnostics memory`, or null when unavailable. */
  memoryBytes: number | null
  /**
   * The process side of a chat session: `running` when verified via `agent_session_records.lease`
   * (with `ps` `lstart` anti-PID-reuse check) or via a CLI `--session-id=` / `--resume=` flag;
   * `stopped` when its lease is released and no live process exists; `unknown` when the lease/db/`ps`
   * cannot confirm either way. Null for terminal-backed sessions, addressed by their terminal instead.
   */
  process: ProcessState | null
  /**
   * The provider conversation id the live process carried on its CLI (`--resume=` / `--session-id=`),
   * when present; null for agents whose CLI carries no id (e.g. `pi`, `antigravity`).
   */
  matchedId: string | null
  /** How the process was verified: `lease` via `lease.ownerProcess` + `lstart`, `id` via CLI flag; null when unmatched. */
  pairing: 'lease' | 'id' | null
  /** The verified agent pid/pgid when matched via `lease` (also carried into `sessions.close` against TOCTOU). */
  matchedPid: number | null
  matchedPgid: number | null
  /** Why the process could not be judged, or how it was verified / exited; null when nothing is to say. */
  processNote: string | null
  /** Whether its tab is still open in Orca; a session only closes after its tab is gone. */
  tab: TabState
}

export type WorkspaceRow = {
  id: string
  name: string
  kind: 'worktree' | 'folder'
  /** The directory `workspace.list` (or worktree id suffix) gives. */
  path: string | null
  terminalCount: number | null
}

export type SessionSnapshot = {
  workspaces: WorkspaceRow[]
  sessions: SessionRow[]
  currentWorkspaceId: string | null
  /** True when Orca cut the workspace list short, so the counts below are a floor. */
  workspacesTruncated: boolean
  /** Workspaces whose `agents.list` was refused or failed; their sessions are missing. */
  failedWorkspaces: number
  /** False when the tab store could not be read; every row is `tab: 'unknown'` and closing is off. */
  tabsReadable: boolean
  /** Why the tab store could not be read, shown to the user; null when it was. */
  tabsError: string | null
  /** The newest first: what this plugin last tried to close, and how it went. */
  recentOps: OpRecord[]
}

/**
 * Why a close did not happen. `terminal_other_workspace` is the one that is a limitation of Orca
 * rather than a failure: `terminal.close` only accepts a terminal of the focused workspace, and
 * this session's terminal belongs to another one. A reclaim run skips it and carries on. The
 * host's own codes (`action_failed`, `not_permitted`, …) still arrive as plain strings.
 */
export type CloseCode =
  | 'not_found'
  | 'list_failed'
  | 'not_idle'
  | 'tab_open'
  | 'tab_unknown'
  | 'terminal_other_workspace'
  | 'not_focused'
  | 'no_handle'
  | 'no_process'
  | 'ambiguous'
  | 'not_group_leader'
  | 'own_group'
  | 'no_parent'
  | 'kind_mismatch'
  | 'start_time_unknown'
  | 'start_time_mismatch'
  | 'process_changed'
  | 'no_record'
  | 'db_failed'
  | 'ps_failed'
  | 'lease_unreconciled'
  | 'lease_not_live'
  | 'remote_host'
  | 'signal_failed'
  | 'still_alive'
  | (string & {})

export type CloseOutcome = {
  ok: boolean
  workspaceId: string
  sessionId: string | null
  /** `terminal` closed the terminal; `signal` sent SIGTERM to the provider's process group. */
  how: 'terminal' | 'signal' | null
  dryRun: boolean
  /** Why it was refused, when `ok` is false. */
  code?: CloseCode
  message?: string
  terminalId?: string
  /** The conversation id the process answered to, when the agent CLI carries one. */
  sessionUuid?: string
  pid?: number
  pgid?: number
  /** What started the process; the dry run reports it so the chain is verifiable. */
  parentArgs?: string
  /** The tab state re-read right before the action (or the refusal); a dry run reports it too. */
  tab?: TabState
}

/** One entry in the plugin's recent-operations log, kept in `orca.storage`. */
export type OpRecord = {
  at: number
  ok: boolean
  dryRun: boolean
  kind: 'terminal' | 'signal'
  title: string
  sessionId: string | null
  terminalId: string | null
  sessionUuid: string | null
  pid: number | null
  pgid: number | null
  message: string | null
}

export type ReclaimResult = {
  outcomes: CloseOutcome[]
  /** True when a close failed and the remaining idle sessions were left alone. */
  stoppedAtFailure: boolean
}

declare module 'orca' {
  interface PluginRequests {
    /**
     * Every workspace and the agent sessions running in them, plus the recent-operations log.
     * `refreshTitles` rebuilds the chat-title map from Orca's CLI instead of using a cached one.
     */
    'sessions.list': {
      input: { refreshTitles?: boolean }
      output: SessionSnapshot
    }
    /**
     * The same real snapshot `sessions.list` returns, with no way to act on it. It exists for the
     * test suite: reading a machine's sessions through the plugin is the honest way to check the
     * tab bookkeeping, while hard-coding a machine's data would rot.
     */
    'sessions.snapshotOnly': {
      input: Record<string, never>
      output: SessionSnapshot
    }
    /**
     * Stops one session; only a `done` session with known state and a closed tab is accepted. The
     * worker re-reads the tab store and, when `pid` is provided, the session's live lease, and
     * verifies `ownerProcess.pid` and `ps` `lstart` before signalling it.
     */
    'sessions.close': {
      input: {
        workspaceId: string
        /** The row's id and its canonical Orca id; a tab or a record may be keyed by either. */
        sessionId?: string | null
        orcaSessionId?: string | null
        /** The workspace directory, so the record lookup narrows exactly as the snapshot does. */
        workspacePath?: string | null
        terminalId?: string | null
        pid?: number | null
        dryRun?: boolean
      }
      output: CloseOutcome
    }
    /**
     * Closes every session in every workspace whose state is `done` and whose tab is already
     * closed, one at a time. Sessions whose tab opened in the meantime, and sessions whose terminal
     * lives in another workspace (Orca closes only the focused workspace's terminals), are skipped
     * and the run continues; their `CloseOutcome.code` says why.
     */
    'sessions.reclaim': {
      input: { dryRun?: boolean }
      output: ReclaimResult
    }
  }
}
