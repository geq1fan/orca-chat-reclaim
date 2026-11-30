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
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * Parses the `sqlite3 -readonly -json` rows `{k, p}` of the `unifiedTabs` parts query.
 * A bad row is skipped on its own; anything that is not an array of rows is `null`.
 */
export function parseTabRows(rows: unknown): OpenTabs | null {
  if (!Array.isArray(rows)) return null
  const agentSessionIds = new Set<string>()
  const terminalIds = new Set<string>()

  for (const row of rows) {
    try {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue
      const { k, p } = row as { k?: unknown; p?: unknown }
      const key = typeof k === 'string' ? (JSON.parse(k) as unknown) : null
      if (!Array.isArray(key) || key[0] !== 'unifiedTabs') continue
      // `p` is a JSON tab array, or an empty string when Orca stored no tabs for that workspace.
      const payload = typeof p === 'string' ? (p.trim() === '' ? [] : (JSON.parse(p) as unknown)) : p
      if (!Array.isArray(payload)) continue
      for (const tab of payload) {
        if (!tab || typeof tab !== 'object' || Array.isArray(tab)) continue
        const entry = tab as { contentType?: unknown; entityId?: unknown }
        const entityId = nonEmptyString(entry.entityId)
        if (!entityId) continue
        if (entry.contentType === 'agent-session') agentSessionIds.add(entityId)
        else if (entry.contentType === 'terminal') terminalIds.add(entityId)
      }
    } catch {
      // One malformed part must not lose every other workspace's tabs.
      continue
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

/**
 * Whether this session still has a tab open. A chat is recognised by its Orca session id (the
 * canonical one and the row id, which for `pi` is a native path), a terminal session by its
 * terminal id. `openTabs === null` means the store was unreadable: `unknown`, never `closed`.
 */
export function tabStateOf(session: TabSession, openTabs: OpenTabs | null): TabState {
  if (openTabs === null) return 'unknown'
  if (session.terminalId !== null) {
    return openTabs.terminalIds.has(session.terminalId) ? 'open' : 'closed'
  }
  const ids = [session.sessionId, session.orcaSessionId].filter(
    (id): id is string => id !== null && id.length > 0
  )
  return ids.some((id) => openTabs.agentSessionIds.has(id)) ? 'open' : 'closed'
}