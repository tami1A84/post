// 札から、待っている予約を探す。送り終わった・取り消したものは、見つからない（null）
import { getHookByToken, getRun } from 'workflow/api';
import { HookNotFoundError } from 'workflow/errors';

export async function findRun(ticket) {
  try {
    const hook = await getHookByToken(ticket);
    return getRun(hook.runId);
  } catch (error) {
    if (HookNotFoundError.is(error)) return null;
    throw error;
  }
}
