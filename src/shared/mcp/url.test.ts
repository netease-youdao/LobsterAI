import { expect, test } from 'vitest';

import { McpUrlValidationError, normalizeMcpServerUrlInput } from './url';

test('normalizeMcpServerUrlInput accepts absolute HTTP URLs', () => {
  expect(normalizeMcpServerUrlInput(' https://mcp.example.com/servers/gcp/mcp ')).toEqual({
    ok: true,
    url: 'https://mcp.example.com/servers/gcp/mcp',
    extracted: false,
  });
});

test('normalizeMcpServerUrlInput extracts one URL from pasted labels', () => {
  expect(normalizeMcpServerUrlInput('\u670D\u52A1 URL: https://mcp.example.com/servers/gcp/mcp')).toEqual({
    ok: true,
    url: 'https://mcp.example.com/servers/gcp/mcp',
    extracted: true,
  });
});

test('normalizeMcpServerUrlInput rejects non-http URLs', () => {
  expect(normalizeMcpServerUrlInput('file:///tmp/mcp')).toEqual({
    ok: false,
    error: McpUrlValidationError.Invalid,
  });
});

test('normalizeMcpServerUrlInput rejects text with multiple URLs', () => {
  expect(normalizeMcpServerUrlInput('https://a.example/mcp https://b.example/mcp')).toEqual({
    ok: false,
    error: McpUrlValidationError.Multiple,
  });
});

test.each([
  ['inline code', '`https://mcp.example.com/mcp`', 'https://mcp.example.com/mcp'],
  ['a pasted label', 'MCP URL: `https://mcp.example.com/mcp`', 'https://mcp.example.com/mcp'],
  ['a query', 'MCP URL: `http://mcp.example.com/mcp?region=cn`', 'http://mcp.example.com/mcp?region=cn'],
  ['plain and inline code copies', 'https://mcp.example.com/mcp `https://mcp.example.com/mcp`', 'https://mcp.example.com/mcp'],
])('normalizeMcpServerUrlInput excludes code delimiters from %s', (_label, input, expectedUrl) => {
  expect(normalizeMcpServerUrlInput(input)).toEqual({
    ok: true,
    url: expectedUrl,
    extracted: true,
  });
});

test.each([
  'https://mcp.example.com/mcp`',
  'https://mcp.example.com/mcp%60',
])('normalizeMcpServerUrlInput preserves direct grave characters in %s', (input) => {
  expect(normalizeMcpServerUrlInput(input)).toEqual({
    ok: true,
    url: 'https://mcp.example.com/mcp%60',
    extracted: false,
  });
});

test.each([
  'MCP URL: "https://mcp.example.com/mcp"',
  "MCP URL: 'https://mcp.example.com/mcp'",
])('normalizeMcpServerUrlInput still extracts a quoted URL from %s', (input) => {
  expect(normalizeMcpServerUrlInput(input)).toEqual({
    ok: true,
    url: 'https://mcp.example.com/mcp',
    extracted: true,
  });
});

test('normalizeMcpServerUrlInput keeps identical plain URLs as one candidate', () => {
  expect(normalizeMcpServerUrlInput('https://mcp.example.com/mcp https://mcp.example.com/mcp')).toEqual({
    ok: true,
    url: 'https://mcp.example.com/mcp',
    extracted: true,
  });
});
