/*
 * Club-side recruiting pipeline helpers: the stage list (with the club's interview rounds expanded) and how each
 * stage maps to the status the student sees once a recruiter pushes it. Mirrors `Club.Candidate.js`.
 */

import type { BadgeAppearance } from '@/components/ui/badge';
import { ApplicationStatus, CandidateStage, ClubCandidate } from '@/Interfaces';

/** One selectable step in the pipeline. Interview rounds are separate steps that share the Interviewing stage. */
export interface PipelineStep {
  key: string;
  stage: CandidateStage;
  interviewRound?: number;
  label: string;
}

/** Round names to show when a club has not named its interview rounds yet. */
const DEFAULT_ROUNDS = ['Interview'];

export const roundsOrDefault = (rounds?: string[]): string[] =>
  rounds && rounds.filter((r) => r.trim()).length > 0 ? rounds.filter((r) => r.trim()) : DEFAULT_ROUNDS;

export const stepKey = (stage: CandidateStage, interviewRound?: number): string =>
  stage === 'Interviewing' ? `Interviewing:${interviewRound ?? 1}` : stage;

/** Every pipeline step for a club, in order: New, Contacted, Applied, each interview round, Offer, Accepted, Rejected. */
export const pipelineSteps = (rounds?: string[]): PipelineStep[] => [
  { key: 'New', stage: 'New', label: 'New' },
  { key: 'Contacted', stage: 'Contacted', label: 'Contacted' },
  { key: 'Applied', stage: 'Applied', label: 'Applied' },
  ...roundsOrDefault(rounds).map((name, i) => ({
    key: stepKey('Interviewing', i + 1),
    stage: 'Interviewing' as const,
    interviewRound: i + 1,
    label: name,
  })),
  { key: 'Offer', stage: 'Offer', label: 'Offer' },
  { key: 'Accepted', stage: 'Accepted', label: 'Accepted' },
  { key: 'Rejected', stage: 'Rejected', label: 'Rejected' },
];

/** The step a candidate is on; a student with no pipeline record is New. */
export const currentStep = (candidate: ClubCandidate | undefined, rounds?: string[]): PipelineStep => {
  const steps = pipelineSteps(rounds);
  if (!candidate) return steps[0];
  if (candidate.stage === 'Interviewing') {
    const roundSteps = steps.filter((s) => s.stage === 'Interviewing');
    const idx = Math.min(Math.max((candidate.interviewRound ?? 1) - 1, 0), roundSteps.length - 1);
    return roundSteps[idx];
  }
  return steps.find((s) => s.stage === candidate.stage) ?? steps[0];
};

/** The status the student would see for a stage, or null for stages that stay private (New, Contacted). */
export const studentStatusForStage = (stage: CandidateStage): ApplicationStatus | null => {
  switch (stage) {
    case 'Applied':
    case 'Interviewing':
    case 'Offer':
    case 'Accepted':
    case 'Rejected':
      return stage;
    default:
      return null;
  }
};

export const stageAppearance = (stage: CandidateStage): BadgeAppearance => {
  switch (stage) {
    case 'Contacted':
      return 'accent';
    case 'Applied':
      return 'info';
    case 'Interviewing':
      return 'warning';
    case 'Offer':
    case 'Accepted':
      return 'success';
    case 'Rejected':
      return 'danger';
    default:
      return 'secondary';
  }
};
