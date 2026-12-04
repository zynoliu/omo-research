import { join } from "node:path"
import type { QuickRecord, VerificationCommand } from "./types"
import { fail } from "./errors"
import { isoNow, randomId, sha256 } from "./util/json"
import { readJson, writeJsonAtomic } from "./storage/atomic"
import type { Layout } from "./storage/layout"

export function quickPath(layout: Layout, quickID: string): string {
  return join(layout.quick, `${quickID}.json`)
}

export function readQuickRecord(layout: Layout, quickID: string): QuickRecord | undefined {
  return readJson<QuickRecord>(quickPath(layout, quickID))
}

export function createQuickRecord(
  layout: Layout,
  sessionID: string,
  request: string,
  verification: VerificationCommand[],
  files: string[],
): QuickRecord {
  const now = isoNow()
  const record: QuickRecord = {
    schemaVersion: 1,
    id: randomId("quick"),
    createdAt: now,
    updatedAt: now,
    sessionID,
    requestDigest: sha256(request),
    scope: request.slice(0, 500),
    files,
    verification,
    evidenceIDs: [],
  }
  writeJsonAtomic(quickPath(layout, record.id), record)
  return record
}

export function assertQuickScope(record: QuickRecord | undefined): QuickRecord {
  if (!record) fail("E_PLAN_NOT_APPROVED", "quick mode requires a QuickRecord")
  if (record.files.length === 0) fail("E_CONFIG_INVALID", "quick mode requires at least one declared file")
  return record
}

export function appendQuickEvidence(layout: Layout, quickID: string, evidenceID: string): void {
  const record = readQuickRecord(layout, quickID)
  if (!record) fail("E_PLAN_NOT_APPROVED", `quick record not found: ${quickID}`)
  if (!record.evidenceIDs.includes(evidenceID)) record.evidenceIDs.push(evidenceID)
  record.updatedAt = isoNow()
  writeJsonAtomic(quickPath(layout, quickID), record)
}
