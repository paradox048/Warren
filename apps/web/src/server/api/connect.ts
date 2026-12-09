import type { Source } from "@warren/core";
import type { Provider } from "@warren/providers";
import { providerFor } from "../providers";
import { HttpError } from "./handler";

/** The adapter for a source the user can connect to, or a clear refusal. */
export function connectableProvider(source: Source): Provider {
  const provider = providerFor(source);
  if (!provider || source === "manual" || source === "import") {
    throw new HttpError(
      400,
      "provider_unavailable",
      "Connecting to that kind of institution is not available yet.",
    );
  }
  return provider;
}
