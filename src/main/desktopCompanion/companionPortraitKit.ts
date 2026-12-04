import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import type { InstalledKitRecord } from '../../shared/kit/constants';
import { SkinWorkflowKind } from '../../shared/skin/constants';

const version = '1.1.0';

export const companionPortraitKit = {
  id: CompanionPortrait.KitId,
  version,
  workflowKind: SkinWorkflowKind.CompanionPortrait,
  name: { zh: '悬浮球形象设计', en: 'Desktop Companion Designer' },
  description: { zh: '制作会挥手、奔跑和回应任务状态的桌面角色。', en: 'Create a desktop character that waves, runs and responds to task events.' },
  tryAsking: [{
    zh: '为我的桌面悬浮球设计一个{角色或动物}，用{颜色和画风}表现它的个性。生成后保存并应用到我的悬浮球。',
    en: 'Design a {character or animal} for my desktop companion in {colors and style}. Save it and apply it to my desktop companion.',
  }],
  skills: { bundle: CompanionPortrait.Bundle, list: [] },
  connectors: [],
  mcpServers: [],
} as const;

export function installedCompanionPortraitKit(): InstalledKitRecord {
  return {
    id: CompanionPortrait.KitId,
    version,
    workflowKind: SkinWorkflowKind.CompanionPortrait,
    installedAt: Date.now(),
    skills: { skillIds: [] },
    connectors: [],
    mcpServers: [],
  };
}
