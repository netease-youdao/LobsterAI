import {
  type CoworkGoal,
  CoworkGoalActivation,
  CoworkGoalStatus,
  formatCoworkGoalUsage,
} from '../../shared/cowork/goal';
import { i18nService } from '../services/i18n';

export const getGoalStatusLabel = (goal: CoworkGoal): string => {
  switch (goal.status) {
    case CoworkGoalStatus.Active:
      return i18nService.t(
        goal.activation === CoworkGoalActivation.Disarmed
          ? 'coworkGoalStatusDisarmed'
          : 'coworkGoalStatusActive',
      );
    case CoworkGoalStatus.Paused:
      return i18nService.t('coworkGoalStatusPaused');
    case CoworkGoalStatus.Blocked:
      return i18nService.t('coworkGoalStatusBlocked');
    case CoworkGoalStatus.UsageLimited:
      return i18nService.t('coworkGoalStatusUsageLimited');
    case CoworkGoalStatus.BudgetLimited:
      return i18nService.t('coworkGoalStatusBudgetLimited');
    case CoworkGoalStatus.Complete:
      return i18nService.t('coworkGoalStatusComplete');
  }
};

export const getGoalSummary = (goal: CoworkGoal): string => {
  const rounds = typeof goal.maxGoalRounds === 'number'
    ? i18nService.t('coworkGoalRoundsProgress')
      .replace('{current}', String(goal.continuationTurns ?? 0))
      .replace('{max}', String(goal.maxGoalRounds))
    : null;
  const usage = formatCoworkGoalUsage(goal);
  return [getGoalStatusLabel(goal), rounds, usage].filter(Boolean).join(' · ');
};

export const getGoalStatusToast = (goal: CoworkGoal): string => {
  const objective = Array.from(goal.objective.trim().replace(/\s+/g, ' '));
  const label = objective.length > 60 ? `${objective.slice(0, 59).join('')}…` : objective.join('');
  return [getGoalSummary(goal), label].filter(Boolean).join(' · ');
};
