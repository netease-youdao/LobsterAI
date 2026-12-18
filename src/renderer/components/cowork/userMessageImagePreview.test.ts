import { describe, expect, test } from 'vitest';

import { ArtifactPreviewHost, ArtifactPreviewProtocol } from '../../../shared/artifactPreview/constants';
import {
  buildOriginalLocalFileUrl,
  resolveUserMessageImageOriginalPath,
  resolveUserMessageImagePreviewSource,
} from './userMessageImagePreview';

describe('userMessageImagePreview', () => {
  test('encodes POSIX, Windows, file://, and special-character paths into localfile URLs', () => {
    const macUrl = new URL(buildOriginalLocalFileUrl('/Users/me/Screenshots/数据 #1?v=2%20final.png', 1700));
    expect(macUrl.protocol).toBe(`${ArtifactPreviewProtocol.LocalFile}:`);
    expect(macUrl.host).toBe(ArtifactPreviewHost.LocalFile);
    expect(decodeURIComponent(macUrl.pathname)).toBe('/Users/me/Screenshots/数据 #1?v=2%20final.png');
    expect(macUrl.searchParams.get('v')).toBe('1700');

    const winUrl = new URL(buildOriginalLocalFileUrl('C:\\Users\\alice\\Pictures\\chart 1.png', 42));
    expect(winUrl.host).toBe(ArtifactPreviewHost.LocalFile);
    expect(decodeURIComponent(winUrl.pathname)).toBe('/C:/Users/alice/Pictures/chart 1.png');
    expect(winUrl.searchParams.get('v')).toBe('42');

    const fileUriUrl = new URL(buildOriginalLocalFileUrl('file:///Users/me/my%20shot.png'));
    expect(decodeURIComponent(fileUriUrl.pathname)).toBe('/Users/me/my shot.png');
    expect(fileUriUrl.search).toBe('');
  });

  test('prefers localPath, then retainedOriginalPath, over the stored base64 thumbnail', () => {
    const withLocal = resolveUserMessageImagePreviewSource({
      name: 'dashboard.png',
      mimeType: 'image/jpeg',
      base64Data: 'dGh1bWI=',
      originalMimeType: 'image/png',
      originalSizeBytes: 2_000_000,
      localPath: '/Users/me/Desktop/dashboard.png',
      retainedOriginalPath: '/Users/me/AppData/cowork-image-originals/s1/abc.png',
      isPreview: true,
    }, 99);

    expect(withLocal).toEqual({
      src: 'localfile://local/Users/me/Desktop/dashboard.png?v=99',
      fallbackSrc: 'data:image/jpeg;base64,dGh1bWI=',
      thumbSrc: 'data:image/jpeg;base64,dGh1bWI=',
      localPath: '/Users/me/Desktop/dashboard.png',
      alt: 'dashboard.png',
      name: 'dashboard.png',
    });

    const withRetained = resolveUserMessageImagePreviewSource({
      name: 'pasted.png',
      mimeType: 'image/jpeg',
      base64Data: 'dGh1bWI=',
      originalMimeType: 'image/png',
      originalSizeBytes: 1_500_000,
      retainedOriginalPath: '/Users/me/Library/Application Support/LobsterAI/cowork-image-originals/s1/abc.png',
      isPreview: true,
    }, 100);

    expect(withRetained).toEqual({
      src: 'localfile://local/Users/me/Library/Application%20Support/LobsterAI/cowork-image-originals/s1/abc.png?v=100',
      fallbackSrc: 'data:image/jpeg;base64,dGh1bWI=',
      thumbSrc: 'data:image/jpeg;base64,dGh1bWI=',
      localPath: '/Users/me/Library/Application Support/LobsterAI/cowork-image-originals/s1/abc.png',
      alt: 'pasted.png',
      name: 'pasted.png',
    });
  });

  test('uses stored data URL directly when no on-disk original path exists', () => {
    const smallImage = resolveUserMessageImagePreviewSource({
      name: 'small.png',
      mimeType: 'image/png',
      base64Data: 'c21hbGw=',
      originalMimeType: 'image/png',
      originalSizeBytes: 5,
      isPreview: true,
    }, 50);

    expect(smallImage).toEqual({
      src: 'data:image/png;base64,c21hbGw=',
      alt: 'small.png',
      name: 'small.png',
    });
    expect(resolveUserMessageImageOriginalPath({
      name: 'blank.png',
      mimeType: 'image/png',
      base64Data: 'YQ==',
      localPath: '   ',
      retainedOriginalPath: '',
    })).toBeUndefined();
  });
});
