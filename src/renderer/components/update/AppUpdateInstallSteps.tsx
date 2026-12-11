import React from 'react';

import {
  type AppUpdateInstallStage,
  type AppUpdateStatus,
} from '../../../shared/appUpdate/constants';
import { i18nService } from '../../services/i18n';
import {
  InstallStepState,
  resolveInstallSteps,
} from './appUpdateStageModel';

interface AppUpdateInstallStepsProps {
  status: AppUpdateStatus;
  installStage?: AppUpdateInstallStage | null;
  progressLabel: string;
}

/**
 * Three-step live installation rail paired with a single luminous progress
 * beam, replacing redundant spinner + bar animations with calm stage feedback.
 */
const AppUpdateInstallSteps: React.FC<AppUpdateInstallStepsProps> = ({
  status,
  installStage,
  progressLabel,
}) => {
  const steps = resolveInstallSteps(status, installStage);

  return (
    <div className="space-y-4">
      <ol className="space-y-2.5" aria-live="polite">
        {steps.map((step) => {
          const label = i18nService.t(step.labelKey);

          if (step.state === InstallStepState.Done) {
            return (
              <li
                key={step.id}
                data-step-state={step.state}
                className="flex items-center gap-2.5 text-xs leading-4 text-secondary"
              >
                <span
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                  aria-hidden="true"
                >
                  <svg
                    className="h-2.5 w-2.5"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M3.5 8.5L6.5 11.5L12.5 5" />
                  </svg>
                </span>
                <span className="min-w-0 truncate">{label}</span>
              </li>
            );
          }

          if (step.state === InstallStepState.Active) {
            return (
              <li
                key={step.id}
                data-step-state={step.state}
                aria-current="step"
                className="flex items-center gap-2.5 text-xs font-medium leading-4 text-foreground"
              >
                <span
                  className="relative flex h-4 w-4 shrink-0 items-center justify-center"
                  aria-hidden="true"
                >
                  <span className="app-update-step-ping motion-reduce:animate-none absolute h-2 w-2 rounded-full bg-foreground" />
                  <span className="relative h-2 w-2 rounded-full bg-foreground" />
                </span>
                <span className="min-w-0 truncate">{label}</span>
              </li>
            );
          }

          return (
            <li
              key={step.id}
              data-step-state={step.state}
              className="flex items-center gap-2.5 text-xs leading-4 text-muted"
            >
              <span
                className="flex h-4 w-4 shrink-0 items-center justify-center"
                aria-hidden="true"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-muted/60" />
              </span>
              <span className="min-w-0 truncate">{label}</span>
            </li>
          );
        })}
      </ol>

      <div
        className="app-update-progress"
        role="progressbar"
        aria-label={progressLabel}
      />
    </div>
  );
};

export default AppUpdateInstallSteps;
