// Upstream kicked a cloud push here once a local write landed in SQLite. This
// build has no cloud backup, so a local write needs nothing more.
export function syncAfterLocalWrite(
  _method: "syncDictionaryNow" | "syncSnippetsNow" | "syncSkillsNow"
): void {}
