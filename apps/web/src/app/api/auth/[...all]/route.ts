import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/server/auth/auth-instance";

// Sign-up, sign-in, two-step, password reset, sessions and Warren's /account routes,
// all served by Better Auth (see src/server/auth/auth.ts).
const handle = (request: Request) => getAuth().handler(request);
export const { GET, POST } = toNextJsHandler(handle);
