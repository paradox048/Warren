import type { AlertType } from "@warren/core";
import { and, asc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import type { Executor } from "../client";
import { alerts, users, userState } from "../schema";

/** One alert waiting to be emailed. */
export interface PendingWarning<T extends AlertType = AlertType> {
  readonly id: string;
  readonly type: T;
  readonly message: string;
  readonly createdAt: Date;
}

/** Everything waiting to be emailed to one user, oldest first. Never empty. */
export interface PendingWarnings<T extends AlertType = AlertType> {
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly warnings: readonly [PendingWarning<T>, ...PendingWarning<T>[]];
}

/**
 * Alerts of the given types that have not been emailed, are still open and were raised
 * within `maxAgeMs` of `now`, for users whose address is confirmed and who have not
 * turned warning emails off (a user with no `user_state` row has them on). Grouped per
 * user.
 *
 * Reads across all users, like `listSyncableConnections`: it is the background worker's
 * scan, never called for a request.
 */
export async function pendingWarnings<T extends AlertType>(
  db: Executor,
  options: { readonly now: Date; readonly types: readonly T[]; readonly maxAgeMs: number },
): Promise<PendingWarnings<T>[]> {
  if (options.types.length === 0) return [];
  const rows = await db
    .select({
      userId: users.id,
      email: users.email,
      name: users.name,
      id: alerts.id,
      type: alerts.type,
      message: alerts.message,
      createdAt: alerts.createdAt,
    })
    .from(alerts)
    .innerJoin(users, eq(users.id, alerts.userId))
    .leftJoin(userState, eq(userState.userId, alerts.userId))
    .where(
      and(
        isNull(alerts.emailedAt),
        isNull(alerts.resolvedAt),
        inArray(alerts.type, [...options.types]),
        gt(alerts.createdAt, new Date(options.now.getTime() - options.maxAgeMs)),
        eq(users.emailVerified, true),
        or(isNull(userState.userId), eq(userState.emailWarnings, true)),
      ),
    )
    .orderBy(asc(users.id), asc(alerts.createdAt), asc(alerts.id));

  const byUser = new Map<
    string,
    {
      userId: string;
      email: string;
      name: string;
      warnings: [PendingWarning<T>, ...PendingWarning<T>[]];
    }
  >();
  for (const row of rows) {
    // Always found: the query asked for these types only.
    const type = options.types.find((t) => t === row.type);
    if (type === undefined) continue;
    const warning = { id: row.id, type, message: row.message, createdAt: row.createdAt };
    const entry = byUser.get(row.userId);
    if (entry) entry.warnings.push(warning);
    else {
      byUser.set(row.userId, {
        userId: row.userId,
        email: row.email,
        name: row.name,
        warnings: [warning],
      });
    }
  }
  return [...byUser.values()];
}

/**
 * Records that these alerts were emailed. Touches only the user's own alerts that are
 * not marked yet, so a second call changes nothing. Returns how many were marked.
 */
export async function markWarningsEmailed(
  db: Executor,
  userId: string,
  alertIds: readonly string[],
  at: Date,
): Promise<number> {
  if (alertIds.length === 0) return 0;
  const rows = await db
    .update(alerts)
    .set({ emailedAt: at })
    .where(
      and(eq(alerts.userId, userId), inArray(alerts.id, [...alertIds]), isNull(alerts.emailedAt)),
    )
    .returning({ id: alerts.id });
  return rows.length;
}

/** Whether the user wants warnings by email. On unless they turned it off. */
export async function getEmailWarnings(db: Executor, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ emailWarnings: userState.emailWarnings })
    .from(userState)
    .where(eq(userState.userId, userId));
  return row?.emailWarnings ?? true;
}

/** Turns warning emails on or off. Returns the stored value. */
export async function setEmailWarnings(
  db: Executor,
  userId: string,
  on: boolean,
): Promise<boolean> {
  const [row] = await db
    .insert(userState)
    .values({ userId, emailWarnings: on })
    .onConflictDoUpdate({ target: userState.userId, set: { emailWarnings: on } })
    .returning({ emailWarnings: userState.emailWarnings });
  return row?.emailWarnings ?? on;
}
