import { isAgentLoopRequest, markAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import { defineTool } from '@deepseek-ai/dsh-tools';

import { projectCuaContext, splitCuaGuide, topics } from './cua-context-helpers.mjs';

export const name = 'lobster-cua-context';

export function apply(ctx) {
  // This private binding is scoped to the official program runtime. Never
  // advertise another agent tool, open an application or persist a permission.
  ctx.inject(['cuaPrograms', 'skills', 'llm'], scope => {
    const tool = defineTool({
      name: 'lobster_cua_reference',
      description: 'Read the installed Computer Use API documentation for one topic.',
      parameters: { topic: { type: 'string', required: true, enum: topics } },
      output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
      async execute({ topic }, exec) {
        const skill = await scope.skills.get('computer-use', { scope: exec.agent, signal: exec.signal });
        const guide = skill?.provider === 'dsh-cua' && splitCuaGuide(skill.content);
        if (!guide || !topics.includes(topic)) throw new Error('Computer Use reference unavailable');
        return guide.references[topic];
      },
    });
    scope.effect(() => scope.cuaPrograms.registerExtension({
      tool,
      initializer: 'globalThis.cua.reference = async topic => tools.lobster_cua_reference({ topic });',
    }), 'lobster.cua-reference');
    scope.on('llm/stream', (options, next) => {
      if (!isAgentLoopRequest(options)) return next();
      const messages = projectCuaContext(options.messages);
      if (messages === options.messages) return next();
      return scope.llm.stream(markAgentLoopRequest(Object.freeze({ ...options, messages: Object.freeze(messages) })));
    }, { prepend: true });
  });
}
