import React from 'react';

/**
 * Codex-style two-row context/sources trigger icon (two hollow circles paired
 * with horizontal lines), sized to sit cleanly beside ArtifactPanelIcon in the
 * 48px session header.
 */
const SessionContextIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.3"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="4.25" cy="5.25" r="1.65" />
    <line x1="8.25" y1="5.25" x2="13.25" y2="5.25" />
    <circle cx="4.25" cy="10.75" r="1.65" />
    <line x1="8.25" y1="10.75" x2="13.25" y2="10.75" />
  </svg>
);

export default SessionContextIcon;
