/**
 * Build a fake credential at runtime from its parts.
 *
 * Secret scanning reads Git history and ignores allow markers, so a literal that looks like a
 * provider key (for example an OpenRouter or GitHub token prefix followed by a body) is flagged
 * even in a test and can only be removed by rewriting history. Never write such a literal in a
 * test, fixture, or comment: split the prefix from the body and join them here instead.
 *
 * Example: syntheticSecret("sk", "or", "v1", "controller", "fixture")
 */
export function syntheticSecret(first: string, ...rest: string[]): string {
  return [first, ...rest].join("-");
}
