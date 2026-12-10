import type Database from 'better-sqlite3';

import { PortraitSheet } from '../../shared/desktopCompanion/portraitAnimation';
import { isAnimatedCompanionPortrait } from '../../shared/desktopCompanion/portraits';
import { CompanionResultMessageType as MessageType } from '../../shared/desktopCompanion/results';
import { SkinToolAction, SkinToolName } from '../../shared/skin/constants';

interface RepairRecord { id: string; name: string; sheets: string | null }
export interface PortraitRepairSource { id: string; name: string; actionSheets: Record<PortraitSheet, string> }

/** A successful host save in this exact conversation is the authority for the original file paths. */
export function previousCompanionSource(db: Database.Database, sessionId: string, name?: string): PortraitRepairSource {
  const result = db.prepare(`
    SELECT p.id, p.name, COALESCE(json_extract(r.metadata, '$.toolResultDetails.actionSheets'),
      json_extract(u.metadata, '$.toolInput.actionSheets')) AS sheets
    FROM cowork_messages r
    JOIN desktop_companion_portraits p ON p.id = json_extract(r.metadata, '$.toolResultDetails.portraitId')
    JOIN cowork_messages u ON u.session_id = r.session_id AND u.type = ? AND u.content = ?
      AND json_extract(u.metadata, '$.toolUseId') = json_extract(r.metadata, '$.toolUseId')
    WHERE r.session_id = ? AND r.type = ? AND COALESCE(json_extract(r.metadata, '$.isError'), 0) = 0
      AND json_extract(u.metadata, '$.toolInput.action') IN (?, ?) AND (? IS NULL OR p.name = ?)
      AND (json_extract(r.metadata, '$.toolResultDetails.actionSheets') IS NOT NULL
        OR json_extract(u.metadata, '$.toolInput.actionSheets') IS NOT NULL)
    ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1
  `).get(MessageType.ToolUse, SkinToolName.Manage, sessionId, MessageType.ToolResult,
    SkinToolAction.SaveCompanionPortrait, SkinToolAction.RepairCompanionPortrait, name ?? null, name ?? null) as RepairRecord | undefined;
  if (!result?.sheets || !isAnimatedCompanionPortrait(result.id)) throw new Error('No matching previously saved animated character in this conversation.');
  const sheets = JSON.parse(result.sheets);
  if (!sheets || !Object.values(PortraitSheet).every(key => typeof sheets[key] === 'string' && sheets[key].length)) {
    throw new Error('The saved character has no complete source sheets.');
  }
  return { id: result.id, name: result.name, actionSheets: sheets };
}
