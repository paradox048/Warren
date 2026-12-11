import { healthRoute } from "@/server/api/health";

// Public by design: it reports only "up" and whether the database answers. Rate-limited
// by address inside healthRoute.
export const GET = healthRoute();
