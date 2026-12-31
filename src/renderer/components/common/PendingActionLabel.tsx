import { ArrowPathIcon } from '@heroicons/react/24/outline';

// Keep the button's intrinsic size and accessible name during an async action.
export default function PendingActionLabel({ pending, label, progress }: {
  pending: boolean;
  label: string;
  progress: string;
}) {
  return (
    <span className="relative block" title={pending ? progress : undefined}>
      <span className={pending ? 'opacity-0' : undefined}>{label}</span>
      {pending && (
        <span role="status" className="absolute inset-0 grid place-items-center">
          <ArrowPathIcon className="h-4 w-4 motion-safe:animate-spin" aria-hidden />
          <span className="sr-only">{progress}</span>
        </span>
      )}
    </span>
  );
}
