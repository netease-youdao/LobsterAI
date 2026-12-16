import { appTasks } from '@ohos/hvigor-ohos-plugin';

import { localExtension } from './hvigor/local-extension';

export default { system: appTasks, plugins: [localExtension(true)] };
