/*
 * Two-pane page frame: a scrolling list on the left and a scrolling detail panel on the right.
 * Stacks vertically on narrow screens.
 */

import React from 'react';

interface MasterDetailProps {
  list: React.ReactNode;
  detail: React.ReactNode;
}

export default function MasterDetail({ list, detail }: MasterDetailProps) {
  return (
    <div className="flex h-full min-h-0 flex-col lg:flex-row">
      <aside className="flex min-h-0 w-full shrink-0 flex-col overflow-y-auto border-b border-border bg-[var(--c3-style-basic-bg-page)] p-4 lg:w-[400px] lg:border-b-0 lg:border-r">
        {list}
      </aside>
      <section className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-background p-6">
        <div className="mx-auto max-w-4xl">{detail}</div>
      </section>
    </div>
  );
}

interface EmptyPanelProps {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  action?: React.ReactNode;
}

export function EmptyPanel({ icon, title, subtitle, action }: EmptyPanelProps) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
      <div className="flex size-12 items-center justify-center rounded-full bg-[var(--wv-maize-soft)] text-[var(--wv-maize-ink)] [&_svg]:size-6">
        {icon}
      </div>
      <div className="text-lg font-semibold text-foreground">{title}</div>
      <p className="max-w-sm text-sm text-muted-foreground">{subtitle}</p>
      {action}
    </div>
  );
}
