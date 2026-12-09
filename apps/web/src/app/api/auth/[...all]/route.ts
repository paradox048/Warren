import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/server/auth/auth-instance";

// Sign-in, sign-out and session routes, served by Better Auth. Sign-up is switched off.
const handle = (request: Request) => getAuth().handler(request);
export const { GET, POST } = toNextJsHandler(handle);
