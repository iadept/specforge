import { z } from 'zod';
import type { NodeKind } from './docs.js';

export const CHANGESET_STATUSES = ['draft', 'in_progress', 'done'] as const;
export type ChangesetStatus = (typeof CHANGESET_STATUSES)[number];
// Слитая фича только читается.
export const CLOSED_CHANGESET_STATUSES: readonly ChangesetStatus[] = ['done'];

export const CHANGE_OPS = ['create', 'update', 'move', 'delete'] as const;
export type ChangeOp = (typeof CHANGE_OPS)[number];

export const createChangesetBody = z.object({
  title: z.string().trim().min(1).max(200),
});
export type CreateChangesetBody = z.infer<typeof createChangesetBody>;

// Статус, который можно выставить руками. done ставит только слияние в main.
export const MANUAL_CHANGESET_STATUSES = ['draft', 'in_progress'] as const satisfies readonly ChangesetStatus[];

// Смена названия, статуса, владельца (автора) и описания фичи.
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
  // Markdown; пустая строка — описания нет.
  description: string;
  status: ChangesetStatus;
  authorId: string | null;
  authorName: string | null;
  changeCount: number;
  // Ветка в репозитории документации; появляется при передаче в разработку.
  gitBranch: string | null;
  // Ветка не создана; в черновике есть правки, которых нет в ветке; ветка совпадает с черновиком.
  gitState: 'not_in_git' | 'changed' | 'synced';
  // В ветке есть коммит, которого нет в черновике (добавлен в git мимо Specforge): Sync перезапишет его.
  branchAhead: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ChangeDto = {
  nodeId: string;
  op: ChangeOp;
  kind: NodeKind;
  // Путь в дереве фичи; у удалённого узла — путь в базовом снимке. Имя узла — последняя часть пути.
  path: string;
};

export type ChangesetDetailDto = ChangesetDto & {
  changes: ChangeDto[];
  // Сколько документов main изменилось после старта фичи: их можно подтянуть кнопкой «Update from main».
  mainChanges: number;
};

// Правка узла как файлы репозитория до и после: в базовом снимке и в фиче.
export type FileDiffDto = {
  nodeId: string;
  op: ChangeOp;
  kind: NodeKind;
  // null — файла нет: узел создан (oldFile) или удалён (newFile) в фиче.
  oldFile: string | null;
  newFile: string | null;
  oldText: string;
  newText: string;
};

// Почему узел не слился: изменён и в main, и в фиче, или дерево после слияния не сходится.
export type MergeConflictDto = { file: string; reason: string };

// История фичи: что и кто в ней делал.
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
  // null — пользователь удалён.
  actorName: string | null;
  createdAt: string;
  // Документ и его версия (для doc_*); путь — на момент события, имя файла — его последняя часть.
  nodeId: string | null;
  versionId: string | null;
  path: string | null;
  // Было и стало: статус или имя владельца.
  from: string | null;
  to: string | null;
  // Сколько документов затронуто (rebased, merged).
  count: number | null;
};

