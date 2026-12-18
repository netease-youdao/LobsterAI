import { CheckIcon, ChevronDownIcon, XCircleIcon as XCircleIconSolid } from '@heroicons/react/20/solid';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import type { DiscoveredModel } from '../../../shared/providers/modelDiscovery';
import { filterDecisionModelCandidates } from '../../services/decisionModel';
import { i18nService } from '../../services/i18n';
import { SETTINGS_META_TEXT } from './settingsTypography';

const INPUT_CLASS =
  'block w-full rounded-xl bg-surface-inset border-border border focus:border-primary focus:ring-1 focus:ring-primary/30 text-foreground px-3 py-2 text-xs';
const ICON_BUTTON_CLASS = 'p-0.5 rounded text-secondary hover:text-foreground transition-colors';

export interface DecisionModelComboboxProps {
  id: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  candidates: readonly DiscoveredModel[];
  /** Increments when a fresh non-empty model fetch finishes so the picker opens automatically. */
  autoOpenTrigger: number;
  onChange: (value: string) => void;
}

export const DecisionModelCombobox: React.FC<DecisionModelComboboxProps> = ({
  id,
  value,
  placeholder,
  disabled = false,
  invalid = false,
  describedBy,
  candidates,
  autoOpenTrigger,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [isFiltering, setIsFiltering] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLUListElement>(null);
  const lastTriggerRef = useRef(autoOpenTrigger);

  const hasCandidates = candidates.length > 0;
  const visibleCandidates = useMemo(
    () => filterDecisionModelCandidates(candidates, value, isFiltering),
    [candidates, isFiltering, value],
  );

  // Close when the candidate list disappears (e.g. provider/endpoint/key changed).
  useEffect(() => {
    if (!hasCandidates) {
      setOpen(false);
      setIsFiltering(false);
      setActiveIndex(-1);
    }
  }, [hasCandidates]);

  // Auto-open the full unfiltered list immediately after a successful fetch.
  useEffect(() => {
    if (autoOpenTrigger > lastTriggerRef.current && hasCandidates && !disabled) {
      setOpen(true);
      setIsFiltering(false);
      setActiveIndex(-1);
    }
    lastTriggerRef.current = autoOpenTrigger;
  }, [autoOpenTrigger, disabled, hasCandidates]);

  // Close on outside pointer interaction.
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
        setIsFiltering(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  // Keep the keyboard-highlighted option visible inside the scrollable list.
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const option = listboxRef.current?.querySelector<HTMLElement>(`[data-option-index="${activeIndex}"]`);
    option?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const selectCandidate = (modelId: string) => {
    onChange(modelId);
    setOpen(false);
    setIsFiltering(false);
    setActiveIndex(-1);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!hasCandidates || event.nativeEvent.isComposing || event.keyCode === 229) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        setIsFiltering(false);
        setActiveIndex(0);
      } else if (visibleCandidates.length > 0) {
        setActiveIndex((prev) => (prev + 1) % visibleCandidates.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        setIsFiltering(false);
        setActiveIndex(visibleCandidates.length - 1);
      } else if (visibleCandidates.length > 0) {
        setActiveIndex((prev) => (prev <= 0 ? visibleCandidates.length - 1 : prev - 1));
      }
    } else if (event.key === 'Enter' && open && activeIndex >= 0 && activeIndex < visibleCandidates.length) {
      event.preventDefault();
      selectCandidate(visibleCandidates[activeIndex].id);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setIsFiltering(false);
      setActiveIndex(-1);
    }
  };

  const listboxId = `${id}-listbox`;
  const trimmedValue = value.trim();
  const hasClearButton = Boolean(value) && !disabled;
  const rightPaddingClass = hasClearButton && hasCandidates
    ? 'pr-14'
    : (hasClearButton || hasCandidates ? 'pr-8' : '');

  return (
    <div ref={containerRef} className="relative">
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open && hasCandidates}
        aria-autocomplete="list"
        aria-controls={hasCandidates ? listboxId : undefined}
        aria-activedescendant={
          open && activeIndex >= 0 && activeIndex < visibleCandidates.length
            ? `${id}-option-${activeIndex}`
            : undefined
        }
        aria-invalid={invalid}
        aria-describedby={describedBy}
        autoComplete="off"
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        onFocus={() => {
          if (hasCandidates && !disabled) {
            setOpen(true);
            setIsFiltering(false);
          }
        }}
        onClick={() => {
          if (!open && hasCandidates && !disabled) {
            setOpen(true);
            setIsFiltering(false);
          }
        }}
        onChange={(event) => {
          onChange(event.target.value);
          if (hasCandidates) {
            setOpen(true);
            setIsFiltering(true);
            setActiveIndex(-1);
          }
        }}
        onKeyDown={handleKeyDown}
        className={`${INPUT_CLASS} ${rightPaddingClass}`}
      />
      {(hasClearButton || hasCandidates) && (
        <div className="absolute right-2 inset-y-0 flex items-center gap-1">
          {hasClearButton && (
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onChange('');
                if (hasCandidates) {
                  setOpen(true);
                  setIsFiltering(false);
                  setActiveIndex(-1);
                }
                inputRef.current?.focus();
              }}
              className={ICON_BUTTON_CLASS}
              title={i18nService.t('clear') || 'Clear'}
              aria-label={i18nService.t('clear') || 'Clear'}
            >
              <XCircleIconSolid className="h-4 w-4" />
            </button>
          )}
          {hasCandidates && (
            <button
              type="button"
              disabled={disabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (open) {
                  setOpen(false);
                  setIsFiltering(false);
                  setActiveIndex(-1);
                } else {
                  setOpen(true);
                  setIsFiltering(false);
                  setActiveIndex(-1);
                  inputRef.current?.focus();
                }
              }}
              className={ICON_BUTTON_CLASS}
              title={i18nService.t('decisionModelToggleList')}
              aria-label={i18nService.t('decisionModelToggleList')}
            >
              <ChevronDownIcon className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
          )}
        </div>
      )}

      {open && hasCandidates && (
        <ul
          ref={listboxRef}
          id={listboxId}
          role="listbox"
          className="absolute left-0 right-0 top-full z-20 mt-1 max-h-56 overflow-y-auto rounded-xl border border-border bg-background p-1 shadow-lg [scrollbar-gutter:stable]"
        >
          {visibleCandidates.length === 0 ? (
            <li className={`px-2.5 py-2 ${SETTINGS_META_TEXT} text-secondary`}>
              {i18nService.t('decisionModelModelsNoMatch')}
            </li>
          ) : (
            visibleCandidates.map((candidate, index) => {
              const selected = trimmedValue === candidate.id;
              const active = index === activeIndex;
              const showDisplayName = Boolean(
                candidate.name && candidate.name.trim() && candidate.name.trim() !== candidate.id,
              );
              return (
                <li
                  key={candidate.id}
                  id={`${id}-option-${index}`}
                  data-option-index={index}
                  role="option"
                  aria-selected={selected}
                >
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => selectCandidate(candidate.id)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                      active
                        ? 'bg-surface-raised text-foreground'
                        : selected
                          ? 'bg-primary-muted/40 text-foreground'
                          : 'text-foreground hover:bg-surface-raised'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-xs text-foreground" title={candidate.id}>
                        {candidate.id}
                      </div>
                      {showDisplayName && (
                        <div className={`truncate ${SETTINGS_META_TEXT} text-secondary`} title={candidate.name}>
                          {candidate.name}
                        </div>
                      )}
                    </div>
                    {selected && <CheckIcon className="h-3.5 w-3.5 shrink-0 text-primary" />}
                  </button>
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
};

export default DecisionModelCombobox;
