/*
 * The round "Ask Maizy" button in the bottom-right corner of the student and recruiter pages, and the chat panel it
 * opens. Students chat about their own clubs and tracker; recruiters chat about the club they're signed in as.
 */

import { useRecruiter } from '@/contexts/recruiter-context';
import { useStudent } from '@/contexts/student-context';
import MaizyAvatar from './MaizyAvatar';
import MaizyChatPanel, { MaizyMode } from './MaizyChatPanel';

interface MaizyLauncherProps {
  /** Which portal's Maizy to show. */
  mode: MaizyMode;
  /** Whether the chat panel is open; the app shell narrows the page beside it. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function MaizyLauncher({ mode, open, onOpenChange }: MaizyLauncherProps) {
  const { student } = useStudent();
  const { club } = useRecruiter();
  const setOpen = onOpenChange;

  if (mode === 'student' ? !student : !club) return null;

  return open ? (
    <MaizyChatPanel mode={mode} onClose={() => setOpen(false)} />
  ) : (
    <button
      type="button"
      onClick={() => setOpen(true)}
      aria-label="Ask Maizy"
      title="Ask Maizy"
      className="group fixed bottom-6 right-6 z-40 flex items-center gap-2 rounded-full border-2 border-[var(--wv-brand-maize)] bg-[var(--wv-brand-blue)] p-1 shadow-[var(--c3-style-shadow-default-lg)] transition-transform hover:scale-105 focus-visible:outline-none focus-visible:shadow-[0_0_0_3px_var(--c3-style-shadow-ring-accent)]"
    >
      <MaizyAvatar className="size-12" />
      <span className="hidden pr-3 text-sm font-semibold text-[var(--wv-brand-maize)] group-hover:inline">
        Ask Maizy
      </span>
    </button>
  );
}
