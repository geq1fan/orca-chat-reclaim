// Whether a session still has its tab open in Orca. Orca persists the open tabs of every workspace
// in the active profile's `profile-state.db` (`profile_state_document_parts`, domain
// `workspaceSession`, part keys `["unifiedTabs","<worktreeId>"]`). The plugin only reads it.
//
// This is Orca's internal store, not a public API: the table or its columns may change with an
// Orca release, so every failure resolves to `unknown` (null) and nothing is closed on a guess.
import { join } from 'node:path'

export type OpenTabs = {
  /** `entityId` of every open `agent-session` tab: an Orca session id. */
  agentSessionIds: Set<string>
  /** `entityId` of every open `terminal` tab: the terminal id `agents.list` reports. */
  terminalIds: Set<string>
}

/** What one read of the tab store returned: the tabs, or why they could not be read. */
export type OpenTabsRead = { tabs: OpenTabs | null; error: string | null }

export type TabState = 'open' | 'closed' | 'unknown'

/** The parts a session can be recognised by inside an open tab. */
export type TabSession = {
  terminalId: string | null
  sessionId: string | null
  orcaSessionId: string | null
  /** More ids the same session may be titled by (row id, canonical id, native path); all count. */
  sessionIds?: readonly (string | null | undefined)[]
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * Parses the `sqlite3 -readonly -json` rows `{k, p}` of the `unifiedTabs` parts query.
 *
 * Fail-closed: the query only returns `unifiedTabs` rows, so a row whose key or payload is not the
 * shape this version understands means the store changed, and the whole read is `null` (`unknown`).
 * Skipping it would drop that workspace's tabs, and every session of it would then read `closed` —
 * the one direction that kills a conversation someone is looking at.
 */
export function parseTabRows(rows: unknown): OpenTabs | null {
  if (!Array.isArray(rows)) return null
  const agentSessionIds = new Set<string>()
  const terminalIds = new Set<string>()

  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null
    const { k, p } = row as { k?: unknown; p?: unknown }
    let key: unknown
    try {
      key = typeof k === 'string' ? JSON.parse(k) : null
    } catch {
      return null
    }
    if (!Array.isArray(key) || key[0] !== 'unifiedTabs') return null
    // Orca stores the tab array as JSON text (`[]` for a workspace with no tabs); anything that is
    // not that array — NULL, `''`, an object payload — is a store this version cannot trust.
    let payload: unknown = p
    if (typeof p === 'string') {
      try {
        payload = JSON.parse(p)
      } catch {
        return null
      }
    }
    if (!Array.isArray(payload)) return null
    for (const tab of payload) {
      if (!tab || typeof tab !== 'object' || Array.isArray(tab)) continue
      const entry = tab as { contentType?: unknown; entityId?: unknown }
      const contentType = entry.contentType
      // A tab this plugin recognises must name the session it holds. If Orca renames `entityId`,
      // that tab would silently vanish and its session would read `closed` — the one direction
      // that kills a conversation someone is looking at. Anything unrecognised (an editor, a
      // preview) is simply not this plugin's business and is skipped.
      if (contentType === 'agent-session' || contentType === 'terminal') {
        const entityId = nonEmptyString(entry.entityId)
        if (!entityId) return null
        if (contentType === 'agent-session') agentSessionIds.add(entityId)
        else terminalIds.add(entityId)
      }
    }
  }

  return { agentSessionIds, terminalIds }
}

/** Parses the whole `sqlite3 -json` output; `null` when it is not a JSON array of rows. */
export function parseOpenTabsOutput(output: string): OpenTabs | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    return null
  }
  return parseTabRows(parsed)
}

/** `activeProfileId` from `orca/orca-profile-index.json`, or null when the file's shape is off. */
export function parseActiveProfileId(profileIndexJson: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(profileIndexJson)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return nonEmptyString((parsed as { activeProfileId?: unknown }).activeProfileId)
}

/**
 * Where the active profile's state lives. `profile-state.db.authority` names the store that owns
 * it: only `sqlite` is readable here, anything else (or an unreadable index) is `null`.
 */
export function resolveProfileStateDbPath(
  orcaDir: string,
  profileIndexJson: string,
  authorityText: string
): string | null {
  if (authorityText.trim() !== 'sqlite') return null
  const profileId = parseActiveProfileId(profileIndexJson)
  if (!profileId) return null
  return join(orcaDir, 'profiles', profileId, 'profile-state.db')
}

/** Every distinct non-empty id this session may appear as, including the row's own id. */
export function sessionTabIds(session: TabSession): string[] {
  const ids = new Set<string>()
  for (const id of [session.sessionId, session.orcaSessionId, ...(session.sessionIds ?? [])]) {
    if (typeof id === 'string' && id.length > 0) ids.add(id)
  }
  return [...ids]
}

/**
 * Whether this session still has a tab open. Any of its ids may be the tab's `entityId`: the tab
 * can hold the canonical Orca session id while `agents.list` reports a native id, or the reverse.
 * A chat with no id at all cannot be matched, so it is `unknown` rather than assumed closed; a
 * terminal session needs no id beyond its `terminalId`, so it is simply open or closed.
 * `openTabs === null` means the store was unreadable: `unknown`, never `closed`.
 */
export function tabStateOf(session: TabSession, openTabs: OpenTabs | null): TabState {
  if (openTabs === null) return 'unknown'
  // A session shown as an agent-session tab is just as open as one with a terminal tab; both count.
  if (session.terminalId !== null && openTabs.terminalIds.has(session.terminalId)) return 'open'
  const ids = sessionTabIds(session)
  if (ids.some((id) => openTabs.agentSessionIds.has(id))) return 'open'
  // A chat with no id cannot be matched against any tab; a terminal has its terminalId to go on.
  return session.terminalId === null && ids.length === 0 ? 'unknown' : 'closed'
}