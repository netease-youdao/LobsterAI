// DSH 0.3.0-rc.5 replaced AgentRegistry.roots() with list(). Older UI
// bundles use roots() to check eligibility for human interaction. Mirror
// dsh-user-questions.assertLiveRoot, including ordinary historical forks.
// Remove when the bundled registry and supported clients agree on the API.
export function installLegacyAgentRoots(registry) {
  if (!registry || typeof registry.list !== 'function' || typeof registry.get !== 'function'
    || 'roots' in registry || !Object.isExtensible(registry)) return;
  const roots = () => registry.list().filter(agent =>
    agent?.session?.header && agent.session.header.origin !== 'subagent'
      && agent.id === agent.session.id && registry.get(agent.id) === agent);
  Object.defineProperty(registry, 'roots', { value: roots, configurable: true });
  return () => {
    if (registry.roots === roots) delete registry.roots;
  };
}
