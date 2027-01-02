import { agentService } from '../../services/agent';
import { applyAppConfigToStore } from '../../services/appConfigModels';
import { authService } from '../../services/auth';
import { configService } from '../../services/config';
import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import { store } from '../../store';
import { synchronizeCompanionTheme } from './companionTheme';

/**
 * Loads what the home composer reads, inside the desktop companion's composer
 * window. Only read paths run here: the main window owns login callbacks,
 * session streams and their analytics, so starting those twice would race.
 *
 * Returns the `auth.accountGeneration` captured just before loading agents so
 * the caller can reload if the account context advances mid-load or afterward.
 */
export async function bootstrapCompanionComposer(): Promise<number> {
  await configService.init({ persist: false });
  // Hydrate cached auth and server models before applying config and loading
  // agents, matching the main window so `applyAppConfigToStore` sees plan
  // models and `accountSessionBoundary` does not wipe freshly loaded agents.
  await authService.hydrateCachedSnapshot();
  applyAppConfigToStore();
  synchronizeCompanionTheme();
  await i18nService.initialize({ persist: false });
  const accountGeneration = store.getState().auth.accountGeneration;
  await Promise.all([coworkService.loadConfig(), agentService.loadAgents()]);
  // Signed-in users also get the server's models and quota.
  void authService.refreshAuthState({ clearOnFailure: true });
  return accountGeneration;
}

/** Picks up settings changed in the main window since the composer was last open. */
export async function refreshCompanionComposer(): Promise<number> {
  await configService.init({ persist: false });
  await authService.hydrateCachedSnapshot();
  applyAppConfigToStore();
  const config = configService.getConfig();
  synchronizeCompanionTheme();
  i18nService.setLanguage(config.language, { persist: false });
  const accountGeneration = store.getState().auth.accountGeneration;
  await Promise.all([coworkService.loadConfig(), agentService.loadAgents()]);
  // Recover if the panel missed a login/logout event while loading or hidden.
  void authService.refreshAuthState({ clearOnFailure: true });
  return accountGeneration;
}
