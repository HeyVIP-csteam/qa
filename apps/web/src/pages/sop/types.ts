import type { RuleType, Severity } from '@icx/shared';

export type RuleStatus = 'candidate' | 'draft' | 'approved' | 'retired';

export interface Rule {
  id: string;
  ruleCode: string;
  versionId: string | null;
  versionNo: number | null;
  versionStatus: string | null;
  documentId: string | null;
  documentCode: string | null;
  documentTitle: string | null;
  title: string;
  sopDefined: boolean;
  excerpt: string | null;
  page: number | null;
  section: string | null;
  clauseId: string | null;
  category: string;
  severity: Severity;
  ruleType: RuleType | null;
  definition: Record<string, unknown> | null;
  recommendedReply: string | null;
  /** Checked only in these currencies; empty = every currency. */
  currencies: string[];
  status: RuleStatus;
  needsReconfirm: boolean;
  createdBy: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  updatedAt: string;
}

export interface Version {
  id: string;
  versionNo: number;
  fileName: string;
  fileType: string;
  status: 'draft' | 'active' | 'inactive';
  pageCount: number | null;
  clauseCount: number | null;
  candidateCount: number | null;
  note: string | null;
  createdAt: string;
  activatedAt: string | null;
  createdBy: string | null;
  hasFile: boolean;
}

export const STATUS_LABEL: Record<RuleStatus, string> = {
  candidate: 'Candidate',
  draft: 'Waiting for approval',
  approved: 'In effect',
  retired: 'Retired',
};
export const STATUS_TONE: Record<RuleStatus, 'slate' | 'amber' | 'green' | 'blue'> = {
  candidate: 'slate',
  draft: 'amber',
  approved: 'green',
  retired: 'slate',
};
