'use strict';

const fs = require('node:fs');
const path = require('node:path');

module.exports = {
  description: 'bind a DSH user-invoked skill projection to its originating prompt',
  apply(runtimeRoot) {
    const file = path.join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-tool-skill/lib/index.js');
    let source = fs.readFileSync(file, 'utf8');
    const receipt = 'plugin:lobsterai/skill-invocation';
    if (source.includes(receipt)) return 'request skill receipts already installed';
    const anchor = 'injections.push(createUserMessage({\n\t\t\t\tcontent: [{\n\t\t\t\t\ttype: "text",\n\t\t\t\t\ttext: renderSkillContent({\n\t\t\t\t\t\t...skill,\n\t\t\t\t\t\t...located(skill.resourceBase, lookup)\n\t\t\t\t\t})\n\t\t\t\t}],\n\t\t\t\tsource\n\t\t\t}));';
    if (source.split(anchor).length !== 2) throw new Error('Pinned user skill injection changed');
    const replacement = anchor.replace('injections.push(createUserMessage(', 'const injection = createUserMessage(').replace('}));', '});')
      + '\n\t\t\tinjections.push(injection);'
      + '\n\t\t\tconst causes = messages.filter(message => invokedSkillNames([message]).includes(name));'
      + '\n\t\t\tif (causes.length === 1 && typeof causes[0].source.rpcId === "string")'
      + '\n\t\t\t\tappendLobsterSkillReceipt(agent.session, "' + receipt + '", { id: injection.id, name, inputId: causes[0].id, requestId: causes[0].source.rpcId });';
    source = 'import { appendPluginRecord as appendLobsterSkillReceipt } from "@deepseek-ai/dsh-session-store";\n' + source.replace(anchor, () => replacement);
    fs.writeFileSync(file, source);
    return 'request skill receipts installed';
  },
};
