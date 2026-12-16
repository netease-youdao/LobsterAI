import test from 'node:test';
import assert from 'node:assert/strict';
import { agentIdentityExcerpt } from '../entry/src/main/ets/model/AgentIdentityExcerpt.js';

test('Agent overview uses Android’s leading heading, readable inline content and first three list items', () => {
  assert.equal(agentIdentityExcerpt('# Identity\n\nUse **clear** [words](https://example.org).\n\n- One\n- Two\n- Three\n- Four\n\n## Later heading'),
    'Identity · Use clear words. · One · Two · Three');
  assert.equal(agentIdentityExcerpt('~~~\ncode\n~~~\n\n| Name | Value |\n| --- | --- |\n| A | B |\n\n---'), '');
  assert.equal(agentIdentityExcerpt('> Hello\n> world\n\nOnly `inline` code.'), 'Hello world · Only inline code.');
});
