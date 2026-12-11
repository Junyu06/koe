// This build has no OpenWhispr account: the user is always signed out, and
// nothing waits on a session. The hook's shape is kept for its readers.
const SIGNED_OUT = {
  isSignedIn: false,
  isGracePeriodOnly: false,
  isLoaded: true,
  session: null,
  user: null,
  isOfflineAccount: false,
  refetch: async () => null,
};

export function useAuth() {
  return SIGNED_OUT;
}
