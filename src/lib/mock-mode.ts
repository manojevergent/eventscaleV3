// Mock/demo data is permanently disabled. Every generator in the codebase
// gates on isMockEnabled(), which always returns false — no synthetic data is
// ever generated, seeded, or loaded, at any time or from any corner of the app.

export function isMockEnabled(): boolean {
  return false;
}

export function setMockEnabled(): void {}

export async function hydrateMockMode(): Promise<boolean> {
  return false;
}

export async function enableMockData(): Promise<void> {}

export async function disableMockData(): Promise<void> {}

export interface PurgeResult {
  ok: boolean;
  mockEnabled: boolean;
  truncated: string[];
  failed: Array<{ table: string; error: string }>;
  demoAccountsDisabled: number;
  demoUsersRemoved: number;
}

export async function purgeAllMockData(): Promise<PurgeResult> {
  return { ok: true, mockEnabled: false, truncated: [], failed: [], demoAccountsDisabled: 0, demoUsersRemoved: 0 };
}
