"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * The token from an emailed link, read once. It is then taken out of the address, so a
 * link that still works is not left in the address bar or the browser's history.
 */
export function useLinkToken(): string | null {
  const searchParams = useSearchParams();
  const [token] = useState(() => searchParams.get("token"));
  useEffect(() => {
    if (token !== null) window.history.replaceState(null, "", window.location.pathname);
  }, [token]);
  return token;
}
