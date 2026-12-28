/**
 * Agent tools that read and edit the presentation LobsterAI has open, in place. Edits go through
 * the live editor, so the user sees them immediately and can undo each call as one step.
 */
export const SlidesAgentTool = {
  Read: 'ppt_read',
  Edit: 'ppt_edit',
} as const;
export type SlidesAgentTool = typeof SlidesAgentTool[keyof typeof SlidesAgentTool];

export const SlidesEditType = {
  SetText: 'set_text',
  ReplaceText: 'replace_text',
  FormatText: 'format_text',
  FormatParagraph: 'format_paragraph',
  SetChartValue: 'set_chart_value',
  SetMetric: 'set_metric',
  ConfirmNumericReview: 'confirm_numeric_review',
  SetTableCell: 'set_table_cell',
  SetBounds: 'set_bounds',
  DeleteShape: 'delete_shape',
  AddTextBox: 'add_text_box',
  AddSlide: 'add_slide',
  DuplicateSlide: 'duplicate_slide',
  DeleteSlide: 'delete_slide',
  MoveSlide: 'move_slide',
  SetNotes: 'set_notes',
} as const;
export type SlidesEditType = typeof SlidesEditType[keyof typeof SlidesEditType];

export const ChartCoordinate = { X: 'x', Y: 'y', Size: 'size' } as const;
export type ChartCoordinate = typeof ChartCoordinate[keyof typeof ChartCoordinate];

export const SlidesAlignment = { Left: 'left', Center: 'center', Right: 'right', Justify: 'justify' } as const;
export type SlidesAlignment = typeof SlidesAlignment[keyof typeof SlidesAlignment];

/** What a shape is, as ppt_read reports it. */
export const SlidesShapeKind = {
  Text: 'text',
  Shape: 'shape',
  Picture: 'picture',
  Table: 'table',
  Group: 'group',
  Chart: 'chart',
  Other: 'other',
} as const;
export type SlidesShapeKind = typeof SlidesShapeKind[keyof typeof SlidesShapeKind];

export const SLIDES_AGENT_TIMEOUT_MS = 60_000;

/** The LobsterAI-managed MCP server that exposes these tools to OpenClaw. */
export const SLIDES_AGENT_MCP_SERVER_NAME = 'lobster-ppt';

/** Tool descriptions and schemas shared by the MCP server and the renderer's validator. */
export const SLIDES_AGENT_TOOL_DEFINITIONS = [
  {
    name: SlidesAgentTool.Read,
    description: [
      'Open a local .pptx in LobsterAI\'s PowerPoint editor (right-side panel) and read its slides.',
      'The default content view returns the revision, slide text, tables, notes, chart series and numbered points. textShapeIdsToRight identifies text boxes already to the right of an ungrouped chart; use their text to check a requested left-chart/right-conclusion arrangement.',
      'If a chart point has an old value being changed elsewhere and clearly refers to a different period or metric, pass its reviewKey in keepReferences with the first edit. Update all related points.',
      'With review:true, check the whole document for structural, layout and data issues. On linked decks, use previewMetric to inspect all changes to a named input before updating it. Only update links within the scope the user requested.',
      'For geometry, style or slide structure, pass preserveLayout:false to get dimensions, layout names, shape names, kinds, groups and coordinates.',
      'Use this before ppt_edit. Prefer these tools over rewriting the .pptx file when the user wants to change an existing presentation:',
      'edits appear live, keep the theme, layouts, animations and everything the tools do not touch, and can be undone in one step.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the .pptx file.' },
        preserveLayout: { type: 'boolean', description: 'Defaults to true. Set false for full shape geometry.' },
        review: { type: 'boolean', description: 'Run document checks and list linked metrics when available.' },
        previewMetric: {
          type: 'object', additionalProperties: false, required: ['metricKey', 'expectedValue', 'value'],
          properties: { metricKey: { type: 'string' }, expectedValue: { type: 'number' }, value: { type: 'number' } },
        },
        slides: { type: 'string', description: 'Slides to read, e.g. "3" or "1-5,8" (default: all).' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: SlidesAgentTool.Edit,
    description: [
      'Apply edits to a .pptx open in LobsterAI\'s PowerPoint editor. Edits apply in order as one undoable step; if any edit is invalid, none is applied.',
      'Changes appear live and save automatically. Pass expectedRevision from ppt_read; if the user changed the presentation since, the call is refused and you must read again.',
      'Content edits preserve existing shapes by default. Set preserveLayout:false when an actual formatting or structural change is needed.',
      'Slides are numbered from 1 in their current order, use shapeId from ppt_read, and lengths are in points. Edit types:',
      'set_text {slide, shape, text} replaces a shape\'s text and keeps its formatting (a newline starts a paragraph, leading tabs set its bullet level);',
      'replace_text {slide?, shape?, find, replace, occurrence?} replaces an exact phrase and keeps the formatting around it (without slide and shape it searches every slide);',
      'format_text {slide, shape, find?, occurrence?, paragraph?, bold?, italic?, underline?, strike?, color? (#RRGGBB), size?, font?} formats a phrase, a paragraph (from 1) or the whole shape;',
      'format_paragraph {slide, shape, paragraph?, alignment? (left|center|right|justify), level?};',
      'set_chart_value {slide, shape (required unless the slide has exactly one chart), series, point, value, coordinate?, expectedValue?} sets an existing numeric point and its embedded workbook cell together; use series and point numbers from ppt_read; coordinate selects x, y (default) or size (bubble charts); expectedValue checks both stored values;',
      'If ppt_edit returns a reviewId and every remaining old value is unrelated, send only path, reviewId, expectedRevision and the exact keepReferences keys. Omit edits. If data was missed, send a corrected full batch instead.',
      'set_metric {metricKey, expectedValue, value} updates one linked input across charts, table cells, text and notes. First use ppt_read with previewMetric, check all targets, then send it alone with the same expectedRevision. Never use this for a change restricted to a single object.',
      'set_table_cell {slide, shape, row, column, text} with rows and columns from 1;',
      'set_bounds {slide, shape, x?, y?, width?, height?, wrapText?}; use wrapText:true for conclusions that must wrap within a column. delete_shape {slide, shape};',
      'add_text_box {slide, text, x?, y?, width?, height?, size?, bold?, color?, alignment?};',
      'add_slide {after?, layout?, title?, body?} adds a slide after slide `after` (default: at the end) with a layout named as in ppt_read (default: the layout of that slide) and fills its title and body placeholders;',
      'duplicate_slide {slide}; delete_slide {slide}; move_slide {slide, position}; set_notes {slide, text} replaces the speaker notes.',
      'Edits run in order, so slide numbers in later edits refer to the presentation after the earlier edits.',
      'The reply lists the changed shapes with their new text, read back from the open presentation after the change, whether the file saved, and whether an original copy was retained. ppt_read reads that same open presentation, so the reply is already the check: when the user asks you to verify or confirm the change, report from it instead of calling ppt_read again.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the .pptx file.' },
        expectedRevision: { type: 'number', description: 'The revision returned by ppt_read.' },
        preserveLayout: { type: 'boolean', description: 'Defaults to true. Set false for requested formatting, geometry or slide structure changes.' },
        reviewId: { type: 'string', description: 'Confirm the pending batch. Omit edits; if echoed, they must exactly match the pending batch.' },
        keepReferences: {
          type: 'array', items: { type: 'string' },
          description: 'Exact keys of old values verified as unrelated: slide/shape/value for text, slide/shape/series/S/point/P/value for chart points.',
        },
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: Object.values(SlidesEditType) },
              reviewId: { type: 'string', description: 'Legacy single-edit confirmation.' },
              coordinate: { type: 'string', enum: Object.values(ChartCoordinate) },
              slide: { type: 'number' },
              shapeId: { type: ['string', 'number'], description: 'Copy shapeId from ppt_read.' },
              shape: { type: ['string', 'number'], description: 'Alias for shapeId.' },
              text: { type: 'string' },
              find: { type: 'string' },
              replace: { type: 'string' },
              occurrence: { type: 'number' },
              paragraph: { type: 'number' },
              bold: { type: 'boolean' },
              italic: { type: 'boolean' },
              underline: { type: 'boolean' },
              strike: { type: 'boolean' },
              color: { type: 'string', description: 'Hex color such as #C00000.' },
              size: { type: 'number', description: 'Font size in points.' },
              font: { type: 'string', description: 'Font family, e.g. 微软雅黑 or Arial.' },
              alignment: { type: 'string', enum: Object.values(SlidesAlignment) },
              level: { type: 'number', description: 'Bullet level from 0.' },
              metricKey: { type: 'string' },
              series: { type: 'integer', minimum: 1 },
              point: { type: 'integer', minimum: 1 },
              value: { type: 'number' },
              expectedValue: { type: 'number' },
              row: { type: 'number' },
              column: { type: 'number' },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              wrapText: { type: 'boolean', description: 'Explicit line wrapping within the text box. Omit to preserve existing layout.' },
              height: { type: 'number' },
              after: { type: 'number' },
              position: { type: 'number' },
              layout: { type: 'string' },
              title: { type: 'string' },
              body: { type: 'string' },
            },
            allOf: [{
              if: { properties: { type: { const: SlidesEditType.SetChartValue } } },
              then: { required: ['slide', 'series', 'point', 'value'] },
            }, {
              if: { properties: { type: { const: SlidesEditType.SetMetric } } },
              then: { required: ['metricKey', 'expectedValue', 'value'], maxProperties: 4 },
            }],
            required: ['type'],
            additionalProperties: false,
          },
        },
      },
      required: ['path'],
      allOf: [{
        if: { required: ['edits'], properties: { edits: {
          contains: { required: ['type'], properties: { type: { const: SlidesEditType.SetMetric } } },
        } } },
        then: { required: ['expectedRevision'], properties: { edits: { maxItems: 1 } }, not: { required: ['reviewId'] } },
      }],
      oneOf: [
        { required: ['edits'], not: { required: ['reviewId'] } },
        { required: ['reviewId', 'expectedRevision', 'keepReferences'] },
      ],
      additionalProperties: false,
    },
  },
] as const;

/** What the managed AGENTS.md section says about these tools; the shared rules are in `buildOfficeAgentPrompt`. */
export const SLIDES_AGENT_GUIDANCE = {
  readTool: SlidesAgentTool.Read,
  editTool: SlidesAgentTool.Edit,
  keeps: 'keeps the theme, layouts and animations',
  replyShows: 'shape texts',
  scope: 'They change text and its formatting, native chart values and embedded workbook cells, table cells, shape positions and sizes, add text boxes, add, duplicate, move and delete slides, and write speaker notes.',
  fileBasedFor: 'pictures, chart redesigns, new designs',
} as const;
