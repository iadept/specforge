import type { ReactNode } from 'react';

// UI icons 16×16, outlined in the text color.
type Props = { className?: string };

const Icon = ({ className, children }: Props & { children: ReactNode }) => (
  <svg
    className={className ? `icon ${className}` : 'icon'}
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

// Paths are the Figma icon export (Components, Icon/*) unchanged.
export const ChevronIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M6 4L10 8L6 12" />
  </Icon>
);

export const ChevronDownIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M4 6L8 10L12 6" />
  </Icon>
);

export const FolderIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M2 4.5H6L7.5 6H14V12.5H2V4.5Z" />
  </Icon>
);

export const FolderOpenIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M2 4.5H6L7.5 6H13V7.5M2 12.5L3.5 7.5H15L13.5 12.5H2Z" />
  </Icon>
);

export const DocIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M12 5L9 2H4V14H12V5ZM9 2V5H12" />
  </Icon>
);

// Composite: Icon/file and Icon/folder outlines with a plus inside.
export const DocPlusIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M12 5L9 2H4V14H12V5ZM9 2V5H12M8 7.5V11.5M6 9.5H10" />
  </Icon>
);

export const FolderPlusIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M2 4.5H6L7.5 6H14V12.5H2V4.5ZM8 7.5V11M6.25 9.25H9.75" />
  </Icon>
);

export const TrashIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M2.5 4.5H13.5M6 4.5V3A0.5 0.5 0 0 1 6.5 2.5H9.5A0.5 0.5 0 0 1 10 3V4.5M4 4.5L4.7 13A1 1 0 0 0 5.7 13.9H10.3A1 1 0 0 0 11.3 13L12 4.5M6.6 7V11.5M9.4 7V11.5" />
  </Icon>
);

export const PlusIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M8 3V13M3 8H13" />
  </Icon>
);

export const BranchIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M5 2.5V13.5M5 10C5 7 11 7.5 11 5.5M11 5.5C11.197 5.5 11.392 5.4612 11.574 5.38582C11.756 5.31044 11.9214 5.19995 12.0607 5.06066C12.1999 4.92137 12.3104 4.75601 12.3858 4.57403C12.4612 4.39204 12.5 4.19698 12.5 4C12.5 3.80302 12.4612 3.60796 12.3858 3.42597C12.3104 3.24399 12.1999 3.07863 12.0607 2.93934C11.9214 2.80005 11.756 2.68956 11.574 2.61418C11.392 2.5388 11.197 2.5 11 2.5C10.803 2.5 10.608 2.5388 10.426 2.61418C10.244 2.68956 10.0786 2.80005 9.93934 2.93934C9.80005 3.07863 9.68956 3.24399 9.61418 3.42597C9.5388 3.60796 9.5 3.80302 9.5 4C9.5 4.19698 9.5388 4.39204 9.61418 4.57403C9.68956 4.75601 9.80005 4.92137 9.93934 5.06066C10.0786 5.19995 10.244 5.31044 10.426 5.38582C10.608 5.4612 10.803 5.5 11 5.5Z" />
  </Icon>
);

export const AlertIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M8 6.5V9.5M8 11.5V12M8 2L14.5 13.5H1.5L8 2Z" />
  </Icon>
);

export const SyncIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M13 6C12.7554 5.06729 12.2463 4.22521 11.534 3.57521C10.8217 2.92522 9.93672 2.49505 8.98558 2.33653C8.03444 2.178 7.05775 2.29789 6.17318 2.68174C5.28861 3.0656 4.53391 3.69704 4 4.5M3 3V5.5H5.5M3 10C3.24463 10.9327 3.75375 11.7748 4.46601 12.4248C5.17826 13.0748 6.06328 13.505 7.01442 13.6635C7.96556 13.822 8.94225 13.7021 9.82682 13.3183C10.7114 12.9344 11.4661 12.303 12 11.5M13 13V10.5H10.5" />
  </Icon>
);

export const MergeIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M5 2.5V13.5M5 5C5 9 11 7.5 11 10.5M11 10.5C10.803 10.5 10.608 10.5388 10.426 10.6142C10.244 10.6896 10.0786 10.8001 9.93934 10.9393C9.80005 11.0786 9.68956 11.244 9.61418 11.426C9.5388 11.608 9.5 11.803 9.5 12C9.5 12.197 9.5388 12.392 9.61418 12.574C9.68956 12.756 9.80005 12.9214 9.93934 13.0607C10.0786 13.1999 10.244 13.3104 10.426 13.3858C10.608 13.4612 10.803 13.5 11 13.5C11.197 13.5 11.392 13.4612 11.574 13.3858C11.756 13.3104 11.9214 13.1999 12.0607 13.0607C12.1999 12.9214 12.3104 12.756 12.3858 12.574C12.4612 12.392 12.5 12.197 12.5 12C12.5 11.803 12.4612 11.608 12.3858 11.426C12.3104 11.244 12.1999 11.0786 12.0607 10.9393C11.9214 10.8001 11.756 10.6896 11.574 10.6142C11.392 10.5388 11.197 10.5 11 10.5Z" />
  </Icon>
);

export const AgentIcon = (p: Props) => (
  <Icon {...p}>
    <path d="M8 5.5V3M6 9H6.01M10 9H10.01M1.5 8.5V10.5M14.5 8.5V10.5M3.5 5.5H12.5V12.5H3.5V5.5Z" />
  </Icon>
);
