import { QueryClient } from '@tanstack/react-query';


export const queryClientInstance = new QueryClient({
	defaultOptions: {
		queries: {
			refetchOnWindowFocus: true,
			staleTime: 30000,
			retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 10000),
			retry: (failureCount, error) => {
				if (failureCount >= 3) return false;
				const status = error?.response?.status ?? error?.status;
				// Don't retry any 4xx, including 429 (Too Many Requests). Retrying a
				// rate-limit response just deepens the storm — back off instead and
				// let the failed query settle. Genuine network errors and 5xx (no
				// status, or status >= 500) still get retried.
				if (status && status >= 400 && status < 500) return false;
				return true;
			},
		},
	},
});
