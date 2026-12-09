import type { Source } from "@warren/core";
import { and, eq } from "drizzle-orm";
import type { Executor } from "../client";
import { providerUsers } from "../schema";

export async function getProviderUser(db: Executor, userId: string, provider: Source) {
  const [row] = await db
    .select()
    .from(providerUsers)
    .where(and(eq(providerUsers.userId, userId), eq(providerUsers.provider, provider)));
  return row ?? null;
}

export async function saveProviderUser(
  db: Executor,
  userId: string,
  provider: Source,
  externalUserId: string,
  secretEnc: string,
): Promise<void> {
  await db
    .insert(providerUsers)
    .values({ userId, provider, externalUserId, secretEnc })
    .onConflictDoUpdate({
      target: [providerUsers.userId, providerUsers.provider],
      set: { externalUserId, secretEnc },
    });
}
