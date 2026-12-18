import React from 'react';

const SettingsSwitch: React.FC<{
  checked: boolean;
  label: string;
  disabled?: boolean;
  compact?: boolean;
  onClick: () => void | Promise<void>;
}> = ({ checked, label, disabled, compact = false, onClick }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={() => {
      void onClick();
    }}
    disabled={disabled}
    className={`relative inline-flex flex-shrink-0 items-center rounded-full transition-colors duration-200 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-surface ${
      compact ? 'h-[22px] w-[38px]' : 'h-6 w-11'
    } ${
      disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
    } ${
      checked
        ? 'bg-primary'
        : 'bg-foreground/15 dark:bg-white/15'
    }`}
  >
    <span
      className={`inline-block transform rounded-full bg-white shadow-[0_1px_2.5px_rgba(0,0,0,0.22)] transition-transform duration-200 ease-out ${
        compact
          ? `h-[18px] w-[18px] ${checked ? 'translate-x-[18px]' : 'translate-x-[2px]'}`
          : `h-4 w-4 ${checked ? 'translate-x-6' : 'translate-x-1'}`
      }`}
    />
  </button>
);

export default SettingsSwitch;
