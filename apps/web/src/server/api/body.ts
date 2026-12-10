/** The largest JSON body a route accepts unless it says otherwise. Real ones are a few hundred bytes. */
export const MAX_JSON_BYTES = 64 * 1024;
/** Room for the multipart boundaries, headers and the other fields around an uploaded file. */
export const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
/** Provider webhooks are small JSON notices. */
export const MAX_WEBHOOK_BYTES = 256 * 1024;

/** A request body larger than the route allows. Nothing past the limit was kept. */
export class BodyTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`The request body is larger than ${maxBytes} bytes`);
    this.name = "BodyTooLargeError";
  }
}

/**
 * Reads a request body, refusing one that is too large without holding it in memory.
 * A Content-Length above the limit is refused before anything is read. The header can be
 * missing (a chunked upload), so the body is also counted as it arrives and reading
 * stops at the limit.
 */
export async function readLimited(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) {
    throw new BodyTooLargeError(maxBytes);
  }
  if (request.body === null) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLargeError(maxBytes);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
