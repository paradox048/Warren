import { NextResponse } from "next/server";
import { strictTransportSecurity } from "./server/api/security-headers";

/**
 * Adds Strict-Transport-Security when the app's public address (APP_URL) is https. It is
 * here and not in next.config.ts because that file's headers are fixed when the image is
 * built, and the address is only known where the image runs. Every other security header
 * is set in next.config.ts.
 */
export function proxy(): NextResponse {
  const response = NextResponse.next();
  const hsts = strictTransportSecurity(process.env.APP_URL);
  if (hsts) response.headers.set("Strict-Transport-Security", hsts);
  return response;
}

export const config = {
  // Pages and API answers. Built files under _next/static gain nothing from it.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
