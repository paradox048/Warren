import { PACKAGE_NAME as CORE } from "@warren/core";

export const PACKAGE_NAME = "@warren/db";
/** Packages this one is allowed to depend on. */
export const DEPENDS_ON = [CORE] as const;
