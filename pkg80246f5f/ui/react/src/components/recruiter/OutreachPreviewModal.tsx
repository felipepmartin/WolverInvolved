/*
 * Preview of a club message before it is sent: every recipient, whether they'll also be emailed (and why not), and
 * the message as that student will read it. Sending happens from here.
 */

import { useEffect, useState } from 'react';
import { Mail, MailX, Send } from 'lucide-react';

import { Alert, AlertContent, AlertDescription, AlertIcon } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import type { BadgeAppearance } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalFooterActions,
  ModalHeader,
  ModalSubtitle,
  ModalTitle,
} from '@/components/ui/modal';
import { EmailStatus, OutreachPreview } from '@/Interfaces';
import { cn } from '@/lib/utils';

const STATUS_LABEL: Record<EmailStatus, string> = {
  Sent: 'Email',
  'Sent to Test Inbox': 'Email (test inbox)',
  Simulated: 'Email (simulated)',
  'In-App Only': 'In-app only',
  'No Interest Shown': 'In-app only: hasn’t saved or RSVP’d',
  'Student Settings': 'In-app only: their email settings',
  'No Email Address': 'In-app only: no email address',
  Failed: 'Email failed',
};

const statusAppearance = (s?: EmailStatus): BadgeAppearance => {
  if (s === 'Sent' || s === 'Sent to Test Inbox' || s === 'Simulated') return 'success';
  if (s === 'Failed') return 'danger';
  if (s === 'In-App Only') return 'secondary';
  return 'warning';
};

interface OutreachPreviewModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preview: OutreachPreview | null;
  emailRequested: boolean;
  sending: boolean;
  error: string | null;
  onSend: () => void;
}

export default function OutreachPreviewModal({
  open,
  onOpenChange,
  preview,
  emailRequested,
  sending,
  error,
  onSend,
}: OutreachPreviewModalProps) {
  const recipients = preview?.recipients ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedId(recipients[0]?.studentId ?? null);
    // Reset the selection whenever a new preview arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview]);

  const selected = recipients.find((r) => r.studentId === selectedId) ?? recipients[0];
  const emailCount = preview?.emailCount ?? 0;

  const deliveryNote = (() => {
    if (!emailRequested || emailCount === 0) return null;
    switch (preview?.emailDelivery) {
      case 'Test Inbox':
        return `Email is in test mode: one copy of this message goes to ${preview.testInbox} instead of the ${emailCount} student${emailCount === 1 ? '' : 's'}.`;
      case 'Simulate':
        return 'Email is simulated in this environment: no emails are sent, but students who would get one are recorded.';
      default:
        return `${emailCount} student${emailCount === 1 ? '' : 's'} will be emailed at their own address.`;
    }
  })();

  return (
    <Modal open={open} onOpenChange={onOpenChange}>
      <ModalContent contentWidth="contained" width="min(880px, calc(100vw - 32px))">
        <ModalHeader>
          <ModalTitle>Review before sending</ModalTitle>
          <ModalSubtitle>
            {recipients.length} student{recipients.length === 1 ? '' : 's'} get this in their WolverInvolved
            notifications
            {emailRequested ? ` · ${emailCount} also by email` : ''}
          </ModalSubtitle>
        </ModalHeader>
        <ModalBody>
          {deliveryNote && (
            <Alert variant="soft" appearance="info" className="mb-3">
              <AlertIcon>
                <Mail />
              </AlertIcon>
              <AlertContent>
                <AlertDescription>{deliveryNote}</AlertDescription>
              </AlertContent>
            </Alert>
          )}
          {recipients.length === 0 ? (
            <p className="text-sm text-muted-foreground">No students match this audience yet.</p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[240px_1fr]">
              <ul className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
                {recipients.map((r) => (
                  <li key={r.studentId}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(r.studentId)}
                      className={cn(
                        'flex w-full flex-col gap-1 rounded-[var(--c3-style-border-radius-4)] border px-2 py-1.5 text-left',
                        selected?.studentId === r.studentId
                          ? 'border-[var(--wv-blue-mid)] bg-[var(--c3-style-basic-bg-selected)]'
                          : 'border-border bg-card hover:bg-muted',
                      )}
                    >
                      <span className="truncate text-sm font-medium text-foreground">{r.studentName}</span>
                      <Badge
                        size="sm"
                        variant="soft"
                        appearance={statusAppearance(r.emailStatus)}
                        leadingIcon={r.emailAllowed ? <Mail /> : <MailX />}
                        className="self-start"
                      >
                        {r.emailStatus ? STATUS_LABEL[r.emailStatus] : 'In-app only'}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
              {selected && (
                <div className="flex min-w-0 flex-col gap-2 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-4">
                  <div className="text-xs text-muted-foreground">As {selected.studentName} will see it</div>
                  <div className="text-base font-semibold text-foreground">{selected.subject}</div>
                  <p className="max-h-[42vh] overflow-y-auto whitespace-pre-line text-sm leading-relaxed text-foreground">
                    {selected.body}
                  </p>
                </div>
              )}
            </div>
          )}
          {error && <p className="mt-3 text-sm text-[var(--c3-style-basic-fg-danger)]">{error}</p>}
        </ModalBody>
        <ModalFooter>
          <ModalFooterActions className="gap-2">
            <Button variant="outline" appearance="secondary" onClick={() => onOpenChange(false)}>
              Keep editing
            </Button>
            <Button
              variant="solid"
              appearance="accent"
              leadingIcon={<Send />}
              loading={sending}
              disabled={recipients.length === 0}
              onClick={onSend}
            >
              Send to {recipients.length} student{recipients.length === 1 ? '' : 's'}
            </Button>
          </ModalFooterActions>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
