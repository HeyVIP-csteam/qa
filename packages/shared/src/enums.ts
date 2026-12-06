export const ROLES = [
  'super_admin',
  'admin',
  'qa_manager',
  'qa_reviewer',
  'team_leader',
  'viewer',
] as const;
export type Role = (typeof ROLES)[number];
/** Roles in use: Owner (stored as super_admin), Admin, Team Leader. The others are retired but kept so old rows stay valid. */
export const ACTIVE_ROLES = ['super_admin', 'admin', 'team_leader'] as const satisfies readonly Role[];
/** Roles that can be given to a user. Owner is never assignable: there is only the one created at /setup. */
export const ASSIGNABLE_ROLES = ['admin', 'team_leader'] as const satisfies readonly Role[];

export const MISTAKE_CATEGORIES = [
  'wrong_information',
  'incorrect_reply',
  'missing_information',
  'sop_violation',
  'unprofessional_communication',
  'poor_customer_handling',
  'missing_greeting',
  'missing_closing',
  'incorrect_process',
  'failure_to_escalate',
  'other',
] as const;
export type MistakeCategory = (typeof MISTAKE_CATEGORIES)[number];

export const SEVERITIES = ['critical', 'major', 'minor', 'opportunity_for_improvement'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const QA_STATUSES = ['pending', 'pass', 'fail', 'review'] as const;
export type QaStatus = (typeof QA_STATUSES)[number];

export const FINDING_TYPES = ['confirmed', 'potential', 'needs_review'] as const;
export type FindingType = (typeof FINDING_TYPES)[number];

/** workflow = ICX workflow automation messages (automatic replies set up by the team). */
export const SENDER_TYPES = ['customer', 'agent', 'bot', 'workflow', 'system'] as const;
export type SenderType = (typeof SENDER_TYPES)[number];

export const RULE_TYPES = [
  'required_phrase',
  'forbidden_phrase',
  'trigger_response',
  'sequence',
  'fact_value',
  'response_time',
  'template_similarity',
  'message_hygiene',
] as const;
export type RuleType = (typeof RULE_TYPES)[number];

export const RULE_STATUSES = ['candidate', 'draft', 'approved', 'retired'] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];

export const REVIEW_DECISIONS = [
  'confirmed',
  'rejected',
  'severity_changed',
  'commented',
  'overridden',
  'reviewed',
] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

/** One message inside chat_sessions.messages_json. Original content is never modified. */
export interface ChatMessage {
  seq: number;
  sender: SenderType;
  senderName: string;
  content: string;
  /** ISO-8601 UTC timestamp */
  sentAt: string;
  /** Original timestamp string exactly as imported */
  rawSentAt?: string;
}
