import { CheckIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';

interface ThemedSelectProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string; description?: string }[];
  className?: string;
  label?: string;
  /** 'sm' matches the compact text-xs inputs used in dense forms. */
  size?: 'md' | 'sm';
}

const SIZE_CLASSES = {
  md: { button: 'rounded-lg px-4 py-2.5 text-sm', list: 'text-sm' },
  sm: { button: 'rounded-xl px-3 py-2 text-xs', list: 'text-xs' },
} as const;

const ThemedSelect: React.FC<ThemedSelectProps> = ({
  id,
  value,
  onChange,
  options,
  className = '',
  label,
  size = 'md',
}) => {
  const sizeClasses = SIZE_CLASSES[size];
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Find the selected option label
  const selectedOption = options.find(option => option.value === value);
  const hasDescriptions = options.some(option => option.description);

  // Handle click outside to close dropdown
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  // Handle option selection
  const handleOptionClick = (optionValue: string) => {
    onChange(optionValue);
    setIsOpen(false);
  };

  return (
    <div className="relative" ref={dropdownRef}>
      <div className="flex items-center space-x-3">
        {label && (
          <label htmlFor={id} className="text-sm font-medium text-foreground whitespace-nowrap">
            {label}
          </label>
        )}
        <div className="flex-1">
          <button
            id={id}
            type="button"
            onClick={() => setIsOpen(!isOpen)}
            className={`flex items-center justify-between w-full ${sizeClasses.button} bg-surface border-border border focus:border-primary focus:ring-1 focus:ring-primary/40 text-foreground ${className}`}
            aria-haspopup="listbox"
            aria-expanded={isOpen}
          >
            <span className="min-w-0 truncate text-left">{selectedOption?.label || value}</span>
            <ChevronDownIcon className="w-4 h-4 ml-2 shrink-0" />
          </button>

          {isOpen && (
            <div className={`absolute z-10 mt-1 overflow-auto rounded-md popover-enter shadow-popover focus:outline-none ${
              hasDescriptions ? 'right-0 w-max min-w-full max-w-[min(23rem,calc(100vw-3rem))] max-h-72' : 'w-full max-h-60'
            }`}>
              <ul
                className={`py-1 overflow-auto ${sizeClasses.list} bg-surface border border-border rounded-lg`}
                role="listbox"
                aria-labelledby={id}
              >
                {options.map((option, index) => (
                  <li
                    key={option.value}
                    className={`cursor-pointer select-none relative pl-3 pr-9 hover:bg-surface-raised ${
                      hasDescriptions ? 'py-2.5' : 'py-1.5'
                    } ${
                      option.value === value ? 'bg-surface-raised' : ''
                    }`}
                    role="option"
                    aria-label={option.description ? option.label : undefined}
                    aria-describedby={option.description ? `${id}-description-${index}` : undefined}
                    aria-selected={option.value === value}
                    onClick={() => handleOptionClick(option.value)}
                  >
                    <span className={`block truncate text-foreground ${
                      option.value === value ? 'font-medium' : 'font-normal'
                    }`}>
                      {option.label}
                    </span>
                    {option.description && (
                      <span id={`${id}-description-${index}`} className="mt-0.5 block text-xs leading-normal text-secondary">
                        {option.description}
                      </span>
                    )}
                    {hasDescriptions && option.value === value && (
                      <CheckIcon aria-hidden="true" className="absolute right-3 top-3 h-4 w-4 text-primary" />
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ThemedSelect;
