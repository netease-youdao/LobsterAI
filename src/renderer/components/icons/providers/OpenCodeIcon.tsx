import React from 'react';

const OpenCodeIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg className={className} fill="currentColor" fillRule="evenodd" height="24" viewBox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg" style={{ flex: '0 0 auto', lineHeight: 1 }}>
    <title>OpenCode</title>
    <rect fillOpacity=".3" height="8" width="8" x="8" y="10" />
    <path d="M4 2h16v20H4V2zm4 4v12h8V6H8z" />
  </svg>
);

export default OpenCodeIcon;
