import { hapTasks } from '@ohos/hvigor-ohos-plugin';

import { localExtension } from '../hvigor/local-extension';

export default { system: hapTasks, plugins: [localExtension(false)] };
