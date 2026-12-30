import { describe, expect, test } from 'vitest';

import { ArtifactNewTabCardId } from './artifactNewTabModel';
import { parseToolPins, toggleToolPin, toolPinsKey } from './artifactToolPins';

describe('artifact tool preferences', () => {
  test('scopes preferences by desktop account including the signed-out profile', () => {
    expect(new Set([null, 'null', 'owner-a', 'owner-b'].map(toolPinsKey)).size).toBe(4);
  });

  test('keeps explicit empty plugin pins distinct from a missing preference', () => {
    const id = ArtifactNewTabCardId.NewMarkdown;
    const pins = parseToolPins(JSON.stringify({ tools: [id, id], plugins: [] }));
    expect(pins).toEqual({ tools: [id], plugins: [] });
    expect(toggleToolPin(pins.tools, id)).toEqual([]);
    expect(toggleToolPin([], id)).toEqual([id]);
    expect(pins.tools).toEqual([id]);
    expect(parseToolPins(null).plugins).toBeUndefined();
  });

  test('malformed local data cannot create fake tools or hide the default plugins', () => {
    for (const value of ['invalid', 'null', '{"tools":42,"plugins":[null]}', '{"tools":false,"plugins":""}']) {
      expect(parseToolPins(value)).toEqual({ tools: [] });
    }
  });
});
