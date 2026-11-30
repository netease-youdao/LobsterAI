import React from 'react';

import { getFileTypeInfo } from '.';

interface FileTypeIconProps {
  fileName: string;
  className?: string;
}

/**
 * Renders the appropriate file-type icon for the given file name.
 * Wraps the icon in a flex span so SVGs stay vertically centered and inherit category color.
 */
const FileTypeIcon: React.FC<FileTypeIconProps> = ({ fileName, className }) => {
  const { icon: Icon, color } = getFileTypeInfo(fileName);
  return (
    <span className="inline-flex shrink-0 items-center justify-center" style={{ color }}>
      <Icon className={className} />
    </span>
  );
};

export default FileTypeIcon;
