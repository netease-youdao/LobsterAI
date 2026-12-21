import { HvigorNode, HvigorPlugin } from '@ohos/hvigor';
import { OhosPluginId } from '@ohos/hvigor-ohos-plugin';
import { existsSync, readFileSync } from 'fs';
import { createRequire } from 'module';
import { resolve } from 'path';

export function localExtension(project: boolean): HvigorPlugin {
  return {
    pluginId: 'local-build-extension',
    apply(node: HvigorNode) {
      node.afterNodeEvaluate(() => {
        const root = project ? node.getNodePath() : resolve(node.getNodePath(), '..');
        const config = resolve(root, '.local/build.json');
        if (!existsSync(config)) return;
        const settings = JSON.parse(readFileSync(config, 'utf8'));
        const extension = createRequire(config)(resolve(settings.extensionRoot, 'scripts/hvigor.cjs'));
        if (project) extension.project(node.getContext(OhosPluginId.OHOS_APP_PLUGIN));
        else extension.entry(node.getContext(OhosPluginId.OHOS_HAP_PLUGIN), root, settings);
      });
    }
  };
}
