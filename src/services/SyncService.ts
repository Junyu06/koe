// This build has no OpenWhispr cloud account, so nothing is backed up or
// synced: every local write stays local. The service keeps upstream's method
// names so the callers that kick a push after a local write need no changes.

export type DictionarySyncResult = "synced" | "skipped" | "failed";

export async function markSpacePurged(_cloudSpaceId: string, _reason?: unknown): Promise<void> {}

export async function releasePurgedSpace(_cloudSpaceId: string): Promise<void> {}

export async function upsertCloudSpaces(_cloudSpaces: unknown[]): Promise<number[]> {
  return [];
}

export class SyncService {
  canSync(): boolean {
    return false;
  }

  startAutoSync(): void {}

  setNoteOpen(_open: boolean): void {}

  requestSyncAll(_reason?: string): void {}

  debouncedPush(_entityType: string, _entityId: number): void {}

  forgetAccount(_accountId: string): void {}

  async purgeTeamSpacesForSignOut(_expectedGeneration?: number): Promise<void> {}

  async ensureNoteSynced(_localId: number): Promise<string | null> {
    return null;
  }

  async syncDictionaryNow(): Promise<DictionarySyncResult> {
    return "skipped";
  }

  async syncSharedDictionaryNow(): Promise<DictionarySyncResult> {
    return "skipped";
  }

  async syncSnippetsNow(): Promise<void> {}

  async syncSkillsNow(): Promise<void> {}

  async syncAnalyticsNow(): Promise<boolean> {
    return false;
  }
}

export const syncService = new SyncService();
