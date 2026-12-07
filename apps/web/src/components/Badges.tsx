import type { ChangeOp, ChangesetStatus } from '@specforge/shared';

// Labels and badges from the design system (Figma: RoleBadge, StatusPill, Avatar, ChangeMark).

// System admin badge (projects have no roles).
export function AdminBadge() {
  return <span className="role-badge strong">Admin</span>;
}

export const STATUS_LABELS: Record<ChangesetStatus, string> = {
  draft: 'Draft',
  in_progress: 'In progress',
  done: 'Done',
};

export function StatusPill({ status, children }: { status: ChangesetStatus; children?: string }) {
  return (
    <span className={`status-pill status-${status}`}>
      <span className="status-dot" aria-hidden="true" />
      {children ?? STATUS_LABELS[status]}
    </span>
  );
}

export const initials = (name: string) =>
  name
    .split(/[\s._@-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');

export function Avatar({ name, size = 28 }: { name: string; size?: 24 | 28 }) {
  return (
    <span className={`avatar avatar-${size}`} title={name}>
      {initials(name)}
    </span>
  );
}

const CHANGE_SIGNS: Record<ChangeOp, string> = { create: '+', update: '•', delete: '−', move: '→' };
const CHANGE_TITLES: Record<ChangeOp, string> = { create: 'Added', update: 'Modified', delete: 'Deleted', move: 'Moved' };

// The symbol is required; the color only repeats it.
export function ChangeMark({ op }: { op: ChangeOp }) {
  return (
    <span className={`change-mark change-${op}`} title={CHANGE_TITLES[op]}>
      {CHANGE_SIGNS[op]}
    </span>
  );
}
