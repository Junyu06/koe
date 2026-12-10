// This build has no OpenWhispr account. The one helper the dictation path
// still calls is kept: there is no session to refresh, so it runs the
// operation once and lets its errors through.
export async function withSessionRefresh<T>(operation: () => Promise<T>): Promise<T> {
  return operation();
}
