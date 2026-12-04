import type { ChangesetStatus } from './changesets.js';
import type { SpaceDto } from './dto.js';

// Проект в списке проектов: сам проект и сводка для карточки.
export type SpaceCardDto = SpaceDto & {
  // Открытые черновики по статусам; слитые — только за последние 7 дней.
  drafts: Partial<Record<ChangesetStatus, number>>;
  // Последняя правка документа или черновика, иначе дата создания проекта.
  updatedAt: string;
};
