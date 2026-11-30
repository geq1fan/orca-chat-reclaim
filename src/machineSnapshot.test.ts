// The one test that reads this machine instead of a fake: it runs the plugin's real tab ops
// (`sqlite3` on the Orca profile store) and checks what the plugin parsed against a direct query
// of the same table. It only reads; nothing is closed and no process is touched.
import { assert, test } from 'orca/testing'
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createSignalOps } from './hostOps'
import { parseActiveProfileId } from './tabState'

const ORCA_DIR = join(homedir(), 'Library', 'Application Support', 'orca')

function cat(path: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('cat', [path], {}, (error, stdout) => resolve(error ? '' : stdout))
  })
}

function sqliteJson(dbPath: string, sql: string): Promise<unknown[] | null> {
  return new Promise((resolve) => {
    execFile(
      'sqlite3',
      ['-readonly', '-json', `file:${dbPath}?mode=ro`, sql],
      { maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve(null)
          return
        }
        try {
          resolve(JSON.parse(stdout || '[]') as unknown[])
        } catch {
          resolve(null)
        }
      }
    )
  })
}

/**
 * Every open tab as `agent-session:<entityId>` / `terminal:<entityId>`, read without the plugin.
 * `null` when the store is not the shape this version understands — the same refusal the plugin
 * makes, so a reshaped store cannot look like a clean comparison.
 */
async function directTabs(dbPath: string): Promise<Set<string> | null> {
  const rows = await sqliteJson(
    dbPath,
    "select part_key as k, payload as p from profile_state_document_parts " +
      "where domain='workspaceSession' and part_key like '[\"unifiedTabs\",%'"
  )
  if (rows === null) return null
  const tabs = new Set<string>()
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') return null
    const part = raw as { k?: unknown; p?: unknown }
    // The plugin reads an empty string or a non-array payload as `unknown`, not as "no tabs"; this
    // direct read must refuse the same way, so a bad store cannot look like a clean comparison.
    if (typeof part.k !== 'string') return null
    let payload: unknown = part.p
    if (typeof part.p === 'string') {
      try {
        payload = JSON.parse(part.p)
      } catch {
        return null
      }
    }
    if (!Array.isArray(payload)) return null
    for (const tab of payload) {
      const entry = tab as { contentType?: unknown; entityId?: unknown }
      if (entry.contentType !== 'agent-session' && entry.contentType !== 'terminal') continue
      if (typeof entry.entityId !== 'string' || entry.entityId === '') return null
      if (entry.contentType === 'agent-session') tabs.add(`agent-session:${entry.entityId}`)
      else tabs.add(`terminal:${entry.entityId}`)
    }
  }
  return tabs
}

test('the real tab store parses to exactly what a direct query of profile-state.db says', async () => {
  const index = await cat(join(ORCA_DIR, 'orca-profile-index.json'))
  const profileId = parseActiveProfileId(index)
  const authority = profileId
    ? (await cat(join(ORCA_DIR, 'profiles', profileId, 'profile-state.db.authority'))).trim()
    : ''

  const read = await createSignalOps().listOpenTabs()
  const dbPath = profileId ? join(ORCA_DIR, 'profiles', profileId, 'profile-state.db') : null
  const direct = dbPath ? await directTabs(dbPath) : null
  if (!profileId || authority !== 'sqlite' || direct === null) {
    // Not an Orca desktop machine with a readable sqlite profile (another authority, no db, a
    // corrupt file): the plugin must answer `unknown`, which the fake-op tests cover in detail.
    // Skip with the reason rather than fail on a machine this plugin does not run on.
    console.log(
      `skipped: ${!profileId ? 'no activeProfileId' : authority !== 'sqlite' ? `authority「${authority}」` : 'the tab table did not answer'}`
    )
    assert.equal(read.tabs, null, 'a store this test cannot read must also be unknown to the plugin')
    return
  }

  assert.equal(read.tabs !== null, true, `listOpenTabs failed: ${read.error ?? ''}`)

  assert.deepEqual([...(read.tabs?.agentSessionIds ?? [])].sort(), [
    ...[...direct].filter((tab) => tab.startsWith('agent-session:')).map((tab) => tab.slice(14))
  ].sort())
  assert.deepEqual([...(read.tabs?.terminalIds ?? [])].sort(), [
    ...[...direct].filter((tab) => tab.startsWith('terminal:')).map((tab) => tab.slice(9))
  ].sort())

  const agents = [...direct].filter((tab) => tab.startsWith('agent-session:')).length
  console.log(
    `real tab store (${profileId}): ${direct.size} open tabs ` +
      `(${agents} agent sessions, ${direct.size - agents} terminals), identical to the plugin's read`
  )
})
