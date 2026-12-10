import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import type { InstalledKitRecord } from '../../shared/kit/constants';
import { SkinWorkflowKind } from '../../shared/skin/constants';

const version = '1.2.3';
const skill = {
  id: CompanionPortrait.SkillId,
  name: { zh: '桌面角色动画设计', en: 'Desktop character animation' },
  description: { zh: '先设计角色，再根据确认的造型制作互动动作。', en: 'Design a character, then animate the approved look.' },
} as const;

export function preferredCompanionImageModel(value: unknown): string | undefined {
  const id = value && typeof value === 'object' && 'preferredImageModelId' in value ? value.preferredImageModelId : undefined;
  return typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) ? id : undefined;
}

export const companionPortraitKit = {
  id: CompanionPortrait.KitId,
  version,
  icon: './desktop-companion/designer-kit.webp',
  author: 'LobsterAI',
  workflowKind: SkinWorkflowKind.CompanionPortrait,
  name: { zh: '悬浮球形象设计', en: 'Desktop Companion Designer' },
  description: { zh: '制作会挥手、奔跑和回应任务状态的桌面角色。', en: 'Create a desktop character that waves, runs and responds to task events.' },
  tryAsking: [{
    zh: '为我的桌面悬浮球设计一个{角色或动物}，用{颜色和画风}表现它的个性。先给我看角色设定图，确认后再做动作并应用。',
    en: 'Design a {character or animal} for my desktop companion in {colors and style}. Show me the design first. After I approve, animate and apply it.',
  }, {
    zh: '做一个水墨竹林里的小侠客，戴斗笠、别竹笛。平时安静呼吸，等我确认时轻轻作揖，完成任务再展开折扇。',
    en: 'Make a quiet ink-wash wanderer with a bamboo flute and a straw hat. Let them bow when waiting for me and flick open a fan when a task finishes.',
  }, {
    zh: '我想养一只蓝白配色的饭点鲸娘，胖鲸尾、白围裙，忙时拿饭勺刨饭，跟我打招呼时别忘了擦掉脸上的饭粒。',
    en: 'Make a blue-and-white whale maid with a big tail and an apron. She shovels rice when busy and wipes a grain off her cheek to say hello.',
  }, {
    zh: '给我做个深蓝色的夜班巡检机器人。工作时盯着琥珀色仪表，出错时举起小扳手，完工亮一盏绿灯。',
    en: 'Design a midnight-blue maintenance robot. It watches an amber gauge, raises a wrench on errors and lights a green lamp when done.',
  }, {
    zh: '做一颗奶白和浅青色的软云团陪我办公。平时动作轻一点，等我回复时冒出小雨滴，任务完成后悄悄放晴。',
    en: 'Make a cream-and-mint cloud for my workday. Keep its idle motion subtle, let a raindrop appear while waiting and let the sun peek out when done.',
  }],
  skills: { bundle: CompanionPortrait.Bundle, list: [skill] },
  connectors: [],
  mcpServers: [],
} as const;

export function installedCompanionPortraitKit(skillId: string = CompanionPortrait.SkillId): InstalledKitRecord {
  return {
    id: CompanionPortrait.KitId,
    version,
    workflowKind: SkinWorkflowKind.CompanionPortrait,
    installedAt: Date.now(),
    skills: { skillIds: [skillId], metadata: { [skillId]: { ...skill, id: skillId } } },
    connectors: [],
    mcpServers: [],
  };
}
