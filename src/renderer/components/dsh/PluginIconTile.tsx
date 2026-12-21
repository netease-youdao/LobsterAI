import { PuzzlePieceIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

interface PluginIconTileProps {
  /** Plugin-provided icon URL. Falls back to the uniform puzzle tile when absent. */
  icon?: string;
  className?: string;
  iconClassName?: string;
}

/**
 * Icon shown for a plugin. Mirrors `SkillIconTile` and `McpIconTile`: renders
 * the plugin icon when available, and otherwise a uniform muted tile so the
 * plugin title stays the first thing you read.
 */
export const PluginIconTile: React.FC<PluginIconTileProps> = ({
  icon,
  className = 'h-10 w-10 rounded-[10px]',
  iconClassName = 'h-5 w-5',
}) => {
  const [imageFailed, setImageFailed] = useState(false);
  const normalizedIcon = icon?.trim();

  useEffect(() => {
    setImageFailed(false);
  }, [normalizedIcon]);

  if (normalizedIcon && !imageFailed) {
    return (
      <span
        aria-hidden="true"
        className={`${className} inline-flex shrink-0 items-center justify-center overflow-hidden bg-surface-raised`}
      >
        <img
          alt=""
          className="h-[68%] w-[68%] object-contain"
          draggable={false}
          src={normalizedIcon}
          onError={() => setImageFailed(true)}
        />
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={`${className} inline-flex shrink-0 items-center justify-center bg-primary-muted text-primary`}
    >
      <PuzzlePieceIcon className={iconClassName} />
    </span>
  );
};
