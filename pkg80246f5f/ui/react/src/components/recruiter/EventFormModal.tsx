/*
 * Create or edit a club event: title, type, date and times, place, details, optional capacity and outside RSVP link,
 * and whether to tell students (new events go to interested students; time or place changes go to RSVPs).
 */

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker';
import { Input } from '@/components/ui/input';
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
import { Textarea } from '@/components/ui/textarea';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import { ClubEvent, EVENT_KINDS, EventSaveResult } from '@/Interfaces';
import { saveClubEvent } from '@/lib/api';
import { cn } from '@/lib/utils';

interface EventFormModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clubId: string;
  /** The event to edit; empty to create one. */
  event?: ClubEvent | null;
  /** Date to start a new event on (e.g. the day clicked on the calendar). */
  defaultDate?: Date;
  onSaved: (result: EventSaveResult) => void;
}

const pad = (n: number) => String(n).padStart(2, '0');
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Local date + "HH:MM" as an ISO timestamp. */
const combine = (day: Date, time: string): string => {
  const [h, m] = time.split(':').map(Number);
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h || 0, m || 0);
  return d.toISOString();
};

function Field({
  id,
  label,
  children,
  className,
}: {
  id: string;
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {children}
    </div>
  );
}

export default function EventFormModal({
  open,
  onOpenChange,
  clubId,
  event,
  defaultDate,
  onSaved,
}: EventFormModalProps) {
  const { reportError } = useErrorBoundary();
  const editing = Boolean(event?.id);

  const [name, setName] = useState('');
  const [kind, setKind] = useState<string | null>('Info Session');
  const [day, setDay] = useState<Date | undefined>(undefined);
  const [start, setStart] = useState('18:00');
  const [end, setEnd] = useState('19:00');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [rsvpLink, setRsvpLink] = useState('');
  const [capacity, setCapacity] = useState('');
  const [notify, setNotify] = useState(true);
  const [email, setEmail] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (event) {
      const s = new Date(event.startTime);
      setName(event.name);
      setKind(event.eventKind ?? null);
      setDay(s);
      setStart(hhmm(s));
      setEnd(event.endTime ? hhmm(new Date(event.endTime)) : '');
      setLocation(event.location ?? '');
      setDescription(event.description ?? '');
      setRsvpLink(event.rsvpLink ?? '');
      setCapacity(event.capacity ? String(event.capacity) : '');
    } else {
      setName('');
      setKind('Info Session');
      setDay(defaultDate);
      setStart('18:00');
      setEnd('19:00');
      setLocation('');
      setDescription('');
      setRsvpLink('');
      setCapacity('');
    }
    setNotify(true);
    setEmail(true);
  }, [open, event, defaultDate]);

  const save = async () => {
    if (!name.trim()) return setError('Give the event a title.');
    if (!day) return setError('Pick a date.');
    if (!start) return setError('Pick a start time.');
    if (end && end <= start) return setError('The event has to end after it starts.');
    const cap = capacity.trim() ? Number(capacity) : undefined;
    if (cap !== undefined && (!Number.isInteger(cap) || cap < 1)) return setError('Capacity must be a whole number.');
    setSaving(true);
    setError(null);
    try {
      const result = await saveClubEvent(
        clubId,
        {
          id: event?.id,
          name: name.trim(),
          eventKind: kind ?? undefined,
          startTime: combine(day, start),
          endTime: end ? combine(day, end) : undefined,
          location: location.trim() || undefined,
          description: description.trim() || undefined,
          rsvpLink: rsvpLink.trim() || undefined,
          capacity: cap,
        },
        notify,
        notify && email,
      );
      onSaved(result);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      reportError(err);
    } finally {
      setSaving(false);
    }
    return undefined;
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange}>
      <ModalContent contentWidth="contained" width="min(640px, calc(100vw - 32px))">
        <ModalHeader>
          <ModalTitle>{editing ? 'Edit event' : 'New event'}</ModalTitle>
          <ModalSubtitle>
            {editing
              ? 'Students who RSVP’d can be told about time or place changes.'
              : 'Students RSVP in WolverInvolved.'}
          </ModalSubtitle>
        </ModalHeader>
        <ModalBody>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id="ev-name" label="Title" className="sm:col-span-2">
              <Input
                id="ev-name"
                value={name}
                placeholder="e.g. Winter Mass Meeting"
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field id="ev-kind" label="Type">
              <Combobox
                id="ev-kind"
                options={EVENT_KINDS.map((k) => ({ value: k, label: k }))}
                value={kind}
                onValueChange={setKind}
                placeholder="Select type"
              />
            </Field>
            <Field id="ev-date" label="Date">
              <DatePicker value={day} onChange={setDay} placeholder="Pick a date" />
            </Field>
            <Field id="ev-start" label="Starts">
              <Input id="ev-start" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
            </Field>
            <Field id="ev-end" label="Ends (optional)">
              <Input id="ev-end" type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
            </Field>
            <Field id="ev-loc" label="Location" className="sm:col-span-2">
              <Input
                id="ev-loc"
                value={location}
                placeholder="Building and room, e.g. Michigan Union, Rogel Ballroom"
                onChange={(e) => setLocation(e.target.value)}
              />
            </Field>
            <Field id="ev-desc" label="Description" className="sm:col-span-2">
              <Textarea
                id="ev-desc"
                rows={3}
                value={description}
                placeholder="What happens and what to bring"
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
            <Field id="ev-cap" label="Capacity (optional)">
              <Input
                id="ev-cap"
                type="number"
                min={1}
                value={capacity}
                placeholder="No limit"
                onChange={(e) => setCapacity(e.target.value)}
              />
            </Field>
            <Field id="ev-link" label="Outside RSVP form (optional)">
              <Input
                id="ev-link"
                value={rsvpLink}
                placeholder="https://…"
                onChange={(e) => setRsvpLink(e.target.value)}
              />
            </Field>
          </div>
          <div className="mt-4 flex flex-col gap-2 rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-blue-soft)] p-3">
            <Checkbox
              checked={notify}
              onCheckedChange={(v) => setNotify(v === true)}
              label={
                editing
                  ? 'If the time or location changed, tell students who RSVP’d'
                  : 'Announce it to interested students (saved your club or RSVP’d before)'
              }
            />
            <Checkbox
              checked={notify && email}
              disabled={!notify}
              onCheckedChange={(v) => setEmail(v === true)}
              label="Also email students who allow it"
            />
          </div>
          {error && <p className="mt-3 text-sm text-[var(--c3-style-basic-fg-danger)]">{error}</p>}
        </ModalBody>
        <ModalFooter>
          <ModalFooterActions className="gap-2">
            <Button variant="outline" appearance="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button variant="solid" appearance="accent" loading={saving} onClick={() => void save()}>
              {editing ? 'Save changes' : 'Create event'}
            </Button>
          </ModalFooterActions>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
