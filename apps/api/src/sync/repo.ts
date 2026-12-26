// Docs repository the sync works with: GitLab, GitHub or a git folder on the server.
// All three do the same: branch head, files at a commit, diff of two commits, one commit of a change set.

export type CommitAction = {
  action: 'create' | 'update' | 'delete' | 'move';
  file_path: string;
  previous_path?: string;
  content?: string;
};

export type CompareDiff = { old_path: string; new_path: string; new_file: boolean; renamed_file: boolean; deleted_file: boolean };

export type CommitInput = {
  branch: string;
  message: string;
  actions: CommitAction[];
  authorName: string;
  authorEmail: string;
};

export type DocsRepo = {
  // Branch head SHA; null: no branch (e.g. the repo is empty).
  branchHead(branch: string): Promise<string | null>;
  listFiles(ref: string): Promise<string[]>;
  readFile(file: string, ref: string): Promise<string>;
  // How many commits from `from` to `to` and which files differ (direct tree comparison).
  compare(from: string, to: string): Promise<{ commits: number; diffs: CompareDiff[] }>;
  // Commit on top of the branch head; creates the branch if missing. url: link to the commit, if the hosting has one.
  commit(input: CommitInput): Promise<{ id: string; url: string | null }>;
};
