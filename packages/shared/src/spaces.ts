import type { ChangesetStatus } from './changesets.js';
import type { SpaceDto } from './dto.js';

// A project in the project list: the project itself and a summary for its card.
export type SpaceCardDto = SpaceDto & {
  // Open drafts by status; merged ones only for the last 7 days.
  drafts: Partial<Record<ChangesetStatus, number>>;
  // Last edit of a document or draft, otherwise the project creation date.
  updatedAt: string;
};
