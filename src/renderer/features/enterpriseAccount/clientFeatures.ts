import { ClientFeature, type ClientFeaturePolicy } from '../../../shared/enterpriseAccount/clientFeatures';
import {
  SKILLS_CONNECTORS_SECTION_ORDER,
  SkillsConnectorsSection,
} from '../../components/skillsAndConnectors/sections';
import { MainView } from '../../types/navigation';

const featureForView: Partial<Record<MainView, ClientFeature>> = {
  [MainView.ScheduledTasks]: ClientFeature.ScheduledTasks,
  [MainView.Experts]: ClientFeature.Experts,
  [MainView.Library]: ClientFeature.Library,
  [MainView.Kits]: ClientFeature.Kits,
  [MainView.Skills]: ClientFeature.Skills,
  [MainView.Connectors]: ClientFeature.Connectors,
};

const sectionView = {
  [SkillsConnectorsSection.Kits]: MainView.Kits,
  [SkillsConnectorsSection.Skills]: MainView.Skills,
  [SkillsConnectorsSection.Connectors]: MainView.Connectors,
} as const;

export function clientVisibility(policy?: ClientFeaturePolicy) {
  const hidden = new Set(policy?.hiddenKeys);
  const allows = (view: MainView) => {
    const feature = featureForView[view];
    return !feature || !hidden.has(feature);
  };
  const sections = SKILLS_CONNECTORS_SECTION_ORDER.filter(section => allows(sectionView[section]));
  function resolve(view: MainView): MainView {
    if (allows(view)) return view;
    if (sections.length && SKILLS_CONNECTORS_SECTION_ORDER.some(section => sectionView[section] === view)) {
      return sectionView[sections[0]];
    }
    return MainView.Cowork;
  }
  // A separate UI overlay preserves manifest restrictions and personal preferences.
  const settings: Record<string, 'hide'> = {};
  for (const key of hidden) if (key.startsWith('settings.')) settings[key] = 'hide';
  return { allows, resolve, sections, settings };
}

export type ClientVisibility = ReturnType<typeof clientVisibility>;
