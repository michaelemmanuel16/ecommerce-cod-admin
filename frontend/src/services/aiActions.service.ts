import apiClient from './api';

/** The AI action APIs (M12-T11): a person confirms or rejects what an AI agent proposed. The Inbox row carries the preview; these calls decide it. */

export interface AiActionResult {
  actionId: string;
  status: 'done' | 'failed';
  /** Why a confirmed change did not run. */
  reason?: string;
}

export interface ConfirmAllResult {
  done: Array<{ actionId: string; summary: string | null }>;
  failed: Array<{ actionId: string; summary: string | null; reason: string }>;
  /** Money and stock changes: never part of Confirm all, they stay waiting for a one-by-one confirm. */
  skipped: Array<{ actionId: string; summary: string | null; reason: string }>;
  /** More waiting actions the person may confirm: the screen offers "Confirm the next 50". */
  remaining: number;
}

export const aiActionsService = {
  async confirm(id: string): Promise<AiActionResult> {
    return (await apiClient.post(`/api/ai-actions/${id}/confirm`)).data;
  },

  async reject(id: string, reason?: string): Promise<void> {
    await apiClient.post(`/api/ai-actions/${id}/reject`, reason ? { reason } : {});
  },

  async confirmAll(): Promise<ConfirmAllResult> {
    return (await apiClient.post('/api/ai-actions/confirm-all')).data;
  },
};
