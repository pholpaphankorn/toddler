// The GitLab API payloads toddler reads, typed by the fields it uses; the API may send more fields than these.

export interface GitLabIssue {
  iid: number;
  title: string;
  description: string | null;
  state: "opened" | "closed";
  labels: string[];
  assignees?: { username: string }[];
  created_at: string;
  closed_at: string | null;
}

export interface GitLabLabel {
  name: string;
}

// An issue link (`is_blocked_by` for a blocker); `state` is the linked issue's.
export interface GitLabLink {
  iid: number;
  link_type: string;
  state?: string;
  issue_link_id: number;
}

export interface GitLabNote {
  body: string;
  system: boolean;
  created_at: string;
}

export interface GitLabProject {
  path_with_namespace: string;
  default_branch: string;
  squash_option?: string;
  permissions?: {
    project_access?: { access_level: number } | null;
    group_access?: { access_level: number } | null;
  };
}

export interface GitLabRequest {
  iid: number;
  web_url: string;
  state: "opened" | "merged" | "closed" | "locked";
  source_branch: string;
  target_branch: string;
  sha?: string;
  detailed_merge_status?: string;
  has_conflicts?: boolean;
  merge_when_pipeline_succeeds?: boolean;
  head_pipeline?: { id: number; status: string; web_url?: string } | null;
}

export interface GitLabJob {
  id: number;
  name: string;
  web_url?: string;
  allow_failure: boolean;
}

export interface GitLabStatus {
  name: string;
  status: string;
  allow_failure: boolean;
  target_url?: string;
}
