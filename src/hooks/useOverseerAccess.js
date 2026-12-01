// STUB (integrator). The shell builder replaces this with the real hook that calls
// overseer_portal_my_access(). Contract: docs/overseer-portal/CONTRACT.md section 1.
export function useOverseerAccess() {
  return { loading: false, access: null, error: "not_available", refetch: () => {} };
}
export default useOverseerAccess;
