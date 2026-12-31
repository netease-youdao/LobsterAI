import React from 'react';

const TrustedRouterIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg className={className} fill="none" height="24" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" width="24" xmlns="http://www.w3.org/2000/svg" style={{ flex: '0 0 auto', lineHeight: 1 }}>
    <title>TrustedRouter</title>
    <path d="M1.4 7.5H6.5L11 12M1.4 16.5H4L8.5 12M1.4 12H15.5M17.4 12H22.6" />
    <circle cx="15.5" cy="12" r="1.9" fill="currentColor" stroke="none" />
  </svg>
);

export default TrustedRouterIcon;
