// The production-facing namespace never gives the agent application-specific
// pilot tools. Legacy regression suites supply their own test fixture instead.
export const verbs = ["native", "status", "request_user"] as const;
