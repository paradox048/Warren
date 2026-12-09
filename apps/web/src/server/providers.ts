import type { Source } from "@warren/core";
import { importProvider, manualProvider, type Provider } from "@warren/providers";

/**
 * The adapter for each source. Plaid and SnapTrade are added in their own milestones;
 * until then a connection of that kind has no adapter and is skipped by the worker.
 */
const adapters: Partial<Record<Source, Provider>> = {
  import: importProvider,
  manual: manualProvider,
};

export function providerFor(source: Source): Provider | null {
  return adapters[source] ?? null;
}
