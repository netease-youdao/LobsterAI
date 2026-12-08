import { SpeakerWaveIcon, StopIcon } from '@heroicons/react/24/outline';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useSelector } from 'react-redux';

import { isSpeechActive, SpeechStatus } from '../../../../shared/desktopCompanion/languageTools';
import { i18nService } from '../../../services/i18n';
import { messageSpeechService } from '../../../services/messageSpeech';
import type { RootState } from '../../../store';
import { scheduleIdleWork } from '../../../utils/idleWork';
import { getCachedMessageSpeechAvailability } from '../../../utils/settledMessageMarkdown';
import { MessageActionButton } from '../MessageActionButton';
import { getMessageSpeechText, hasMessageSpeechText } from './text';

interface MessageSpeechButtonProps {
  messageId: string;
  content: string;
  className?: string;
}

export default function MessageSpeechButton({ messageId, content, className }: MessageSpeechButtonProps) {
  const isLoggedIn = useSelector((state: RootState) => state.auth.isLoggedIn);
  const playback = useSyncExternalStore(messageSpeechService.subscribe, messageSpeechService.getSnapshot, messageSpeechService.getSnapshot);
  const known = getCachedMessageSpeechAvailability(messageId, content);
  const [checked, setChecked] = useState<{ content: string; speakable: boolean }>();
  useEffect(() => {
    if (known !== undefined || checked?.content === content) return;
    // Plans and very large or just-finished streamed replies can have a different layout from their copy text.
    return scheduleIdleWork(() => {
      const speakable = getCachedMessageSpeechAvailability(messageId, content) ?? hasMessageSpeechText(content);
      setChecked({ content, speakable });
    }, 250);
  }, [messageId, content, known, checked]);
  if (!(known ?? (checked?.content === content && checked.speakable))) return null;
  const active = playback.messageId === messageId && isSpeechActive(playback.status);
  const loading = active && playback.status === SpeechStatus.Loading;
  const label = i18nService.t(loading ? 'coworkReadAloudPreparing' : active ? 'coworkReadAloudStop'
    : !isLoggedIn ? 'coworkReadAloudLoginHint' : 'coworkReadAloud');

  return (
    <MessageActionButton
      label={label}
      pressed={active}
      // While reading, only the icon changes: an ink-colored outline stop square in the
      // same line style as its neighbors, with no fill so the toolbar stays even.
      className={`${className ?? ''}${active ? ' !text-neutral-950 dark:!text-white' : ''}`}
      onClick={event => {
        event.stopPropagation();
        if (active) messageSpeechService.stop();
        else if (!isLoggedIn) messageSpeechService.requestLogin();
        else messageSpeechService.toggle(messageId, getMessageSpeechText(content));
      }}
    >
      {loading ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" aria-hidden="true" />
        : active ? <StopIcon className="h-3.5 w-3.5" aria-hidden="true" />
        : <SpeakerWaveIcon className="h-3.5 w-3.5" aria-hidden="true" />}
    </MessageActionButton>
  );
}
