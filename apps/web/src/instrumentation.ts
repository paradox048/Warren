/**
 * Runs once as the Next server starts, before it answers any request (not during
 * `next build`). It checks the settings and stops the server when one is missing or
 * wrong, with a message that names the setting and never its value.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { checkEnvAtStart } = await import("./server/env");
    checkEnvAtStart("web");
  }
}
