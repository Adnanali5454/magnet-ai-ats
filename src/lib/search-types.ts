/** Shapes returned by /api/app/search/*, /jobs/{id}/rediscover and /ask/*. */
export interface SearchHit {
  id: string;
  full_name: string;
  headline: string | null;
  current_title: string | null;
  current_company: string | null;
  city: string | null;
  total_experience_months: number | null;
  notice_period_days?: number | null;
  skills: string[];
  relevance: number;
  match: { semantic_rank: number | null; keyword_rank: number | null; similarity: number | null };
  reasons: string[];
  matched_skills: string[];
  similar_roles: string[];
  source?: { key: string; name: string } | null;
  future_jobs_consent?: boolean;
  past_applications?: { job_title: string; outcome: string; when: string }[];
}
export interface SearchResponse {
  data: SearchHit[];
  meta: { query: string; mode: string; took_ms: number; embedding_model: string | null };
}
export interface RediscoverResponse {
  job: { id: string; code: string; title: string; status: string };
  data: SearchHit[];
  meta: { took_ms: number; embedding_model: string | null; consent: string };
}
export interface AddResult {
  dry_run: boolean;
  added: number;
  skipped: number;
  results: { candidate_id: string; name?: string; ok: boolean; reason?: string }[];
}

export interface AskChartData {
  kind: "bar";
  title: string;
  labels: string[];
  values: number[];
  unit?: string;
}
export interface AskCardData {
  pending_id: string;
  title: string;
  items: { label: string; from?: string | null; to?: string | null; ok: boolean; note?: string }[];
  effects: string[];
  blocked: number;
  expires_at: string;
  status: "pending" | "executed" | "cancelled" | "expired" | "failed";
  result?: string;
}
export interface AskMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  created_at: string;
  meta: {
    chart?: AskChartData;
    card?: AskCardData;
    tools?: { name: string; ok: boolean }[];
    notes?: string[];
    refused?: string;
    mock?: boolean;
  };
}
export interface AskConversationSummary {
  id: string;
  title: string;
  last_message_at: string;
  expires_at: string;
}
export interface AskConversation extends AskConversationSummary {
  messages: AskMessage[];
}
export interface AskConfigView {
  enabled: boolean;
  per_user_daily_usd: number;
  per_minute: number;
  model: string;
  provider: string;
  mock: boolean;
  retention_days: number;
  tools: {
    name: string;
    kind: "read" | "write";
    summary: string;
    args: string;
    enabled: boolean;
  }[];
}
