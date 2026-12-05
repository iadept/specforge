// Репозиторий документации, с которым работает синхронизация: GitLab, GitHub или git-папка на сервере.
// Все три умеют одно и то же: вершина ветки, файлы на коммите, разница двух коммитов, один коммит набора правок.

export type CommitAction = {
  action: 'create' | 'update' | 'delete' | 'move';
  file_path: string;
  previous_path?: string;
  content?: string;
};

export type CompareDiff = { old_path: string; new_path: string; new_file: boolean; renamed_file: boolean; deleted_file: boolean };

// startFrom — коммит, от которого начинается новая ветка; для существующей ветки не задаётся.
export type CommitInput = {
  branch: string;
  message: string;
  actions: CommitAction[];
  authorName: string;
  authorEmail: string;
  startFrom?: string;
};

export type DocsRepo = {
  // SHA вершины ветки; null — ветки нет (например, репозиторий пуст).
  branchHead(branch: string): Promise<string | null>;
  // Имена всех веток репозитория.
  listBranches(): Promise<string[]>;
  listFiles(ref: string): Promise<string[]>;
  readFile(file: string, ref: string): Promise<string>;
  // Сколько коммитов от from до to и какие файлы различаются (прямое сравнение деревьев).
  compare(from: string, to: string): Promise<{ commits: number; diffs: CompareDiff[] }>;
  // Коммит поверх вершины ветки; ветки нет — создаётся. url — ссылка на коммит, если у хостинга она есть.
  commit(input: CommitInput): Promise<{ id: string; url: string | null }>;
  // Создаёт ветку на коммите from; если ветка уже есть — ничего не делает.
  createBranch(branch: string, from: string): Promise<void>;
  // Удаляет ветку; если её уже нет — ничего не делает.
  deleteBranch(branch: string): Promise<void>;
};
