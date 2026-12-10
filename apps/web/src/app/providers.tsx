"use client";

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@warren/core";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { isSignedOut, keys } from "@/lib/api";

export function Providers({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [client] = useState(() => {
    // The one place an expired session is handled: whichever request the server refuses
    // first, nothing from the old session stays on screen and the user goes to sign in.
    const signedOut = (error: unknown) => {
      if (!isSignedOut(error)) return;
      // Already dealt with: screens still on their way out may be refused again, and
      // clearing a second time would only make them ask a third.
      if (queryClient.getQueryData(keys.session) === null) return;
      // The shell hides every screen as soon as it knows nobody is signed in.
      queryClient.setQueryData(keys.session, null);
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== keys.session[0] });
      router.replace("/sign-in");
    };
    const queryClient: QueryClient = new QueryClient({
      queryCache: new QueryCache({ onError: signedOut }),
      mutationCache: new MutationCache({ onError: signedOut }),
      defaultOptions: {
        queries: {
          staleTime: 30_000,
          refetchOnWindowFocus: true,
          // Being signed out or asking for something that is not there will not fix itself.
          retry: (failures, error) =>
            !(error instanceof ApiError && error.status < 500) && failures < 2,
        },
      },
    });
    return queryClient;
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
