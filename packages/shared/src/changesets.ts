import { z } from 'zod';
import type { NodeKind } from './docs.js';

export const CHANGESET_STATUSES = ['draft', 'in_progress', 'done'] as const;
export type ChangesetStatus = (typeof CHANGESET_STATUSES)[number];
// A merged feature is read-only.
export const CLOSED_CHANGESET_STATUSES: readonly ChangesetStatus[] = ['done'];

export const CHANGE_OPS = ['create', 'update', 'move', 'delete'] as const;
export type ChangeOp = (typeof CHANGE_OPS)[number];

export const createChangesetBody = z.object({
  title: z.string().trim().min(1).max(200),
});
export type CreateChangesetBody = z.infer<typeof createChangesetBody>;

// Status that can be set by hand. Only merging into main sets done.
export const MANUAL_CHANGESET_STATUSES = ['draft', 'in_progress'] as const satisfies readonly ChangesetStatus[];

// Change a feature's name, status, owner (author) and description.
export const updateChangesetBody = z
  .object({
    title: z.string().trim().min(1).max(200),
    status: z.enum(MANUAL_CHANGESET_STATUSES),
    description: z.string().max(100_000),
    authorId: z.string().uuid(),
  })
  .partial();
export type UpdateChangesetBody = z.infer<typeof updateChangesetBody>;

export type ChangesetDto = {
  id: string;
  title: string;
  // Markdown; empty string means no description.
  description: string;
  status: ChangesetStatus;
  authorId: string | null;
  authorName: string | null;
  changeCount: number;
  createdAt: string;
  updatedAt: string;
};

export type ChangeDto = {
  nodeId: string;
  op: ChangeOp;
  kind: NodeKind;
  // Path in the feature tree; for a deleted node, the path in the base snapshot. Node name is the last path segment.
  path: string;
};

export type ChangesetDetailDto = ChangesetDto & {
  changes: ChangeDto[];
  // How many main documents changed since the feature started: they can be pulled in with the "Update from main" button.
  mainChanges: number;
};

// A node edit as repository files before and after: in the base snapshot and in the feature.
export type FileDiffDto = {
  nodeId: string;
  op: ChangeOp;
  kind: NodeKind;
  // null means no file: the node was created (oldFile) or deleted (newFile) in the feature.
  oldFile: string | null;
  newFile: string | null;
  oldText: string;
  newText: string;
};

// Why a node didn't merge: changed in both main and the feature, or the tree doesn't add up after merging.
// nodeId is set when the conflict can be resolved by choosing a side; the texts (both sides changed the document) also allow custom text.
export type MergeConflictDto = {
  file: string;
  reason: string;
  nodeId: string | null;
  mainText: string | null;
  featureText: string | null;
};

// How to resolve a conflict of one document: keep the main version, keep the feature version, or take custom text.
export type ConflictResolution = { use: 'main' | 'feature' } | { text: string };
export type MergeBody = { resolutions?: Record<string, ConflictResolution> };

// Feature history: what was done in it and by whom.
export const FEATURE_EVENT_KINDS = [
  'created',
  'doc_created',
  'doc_updated',
  'doc_deleted',
  'status_changed',
  'owner_changed',
  'description_changed',
  'rebased',
  'merged',
] as const;
export type FeatureEventKind = (typeof FEATURE_EVENT_KINDS)[number];

export type FeatureEventDto = {
  id: string;
  kind: FeatureEventKind;
  // null means the user was deleted.
  actorName: string | null;
  createdAt: string;
  // Document and its version (for doc_*); path as of the event, file name is its last segment.
  nodeId: string | null;
  versionId: string | null;
  path: string | null;
  // Before and after: status or owner name.
  from: string | null;
  to: string | null;
  // How many documents were affected (rebased, merged).
  count: number | null;
};

