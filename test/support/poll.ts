/**
 * Wait for a condition instead of sleeping for a fixed time. The check returns a value once the
 * condition holds (undefined, null or false means "not yet"). The budget must be a named constant
 * from budgets.ts, and the description appears in the failure so a timeout says what never happened.
 */
export async function waitForCondition<T>(
  description: string,
  check: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  budgetMs: number,
  intervalMs = 25,
): Promise<T> {
  const deadline = Date.now() + budgetMs;
  let lastError: unknown;
  for (;;) {
    try {
      const value = await check();
      if (value !== undefined && value !== null && value !== false) return value;
      lastError = undefined;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() >= deadline) {
      const detail = lastError instanceof Error ? `; last error: ${lastError.message}` : "";
      throw new Error(`Timed out after ${budgetMs} ms waiting for ${description}${detail}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
