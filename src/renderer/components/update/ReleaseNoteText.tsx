import React from 'react';

import {
  parseReleaseNoteSegments,
  ReleaseNoteSegmentKind,
} from './formatReleaseNoteSegments';

interface ReleaseNoteTextProps {
  text: string;
}

const INLINE_CODE_CLASS_NAME =
  'mx-0.5 inline-block rounded border border-border bg-foreground/[0.05] px-1.5 py-[0.5px] font-mono text-[12px] leading-[1.35] text-foreground';

/**
 * Renders a single release-note line with inline backtick code spans styled as
 * neutral monospace pills.
 */
const ReleaseNoteText: React.FC<ReleaseNoteTextProps> = ({ text }) => {
  const segments = parseReleaseNoteSegments(text);

  if (segments.length === 0) {
    return null;
  }

  return (
    <>
      {segments.map((segment, index) => (
        segment.kind === ReleaseNoteSegmentKind.Code ? (
          <code key={index} className={INLINE_CODE_CLASS_NAME}>
            {segment.value}
          </code>
        ) : (
          <React.Fragment key={index}>{segment.value}</React.Fragment>
        )
      ))}
    </>
  );
};

export default ReleaseNoteText;
