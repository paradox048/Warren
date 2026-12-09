import { PACKAGE_NAME as CORE } from "@warren/core";

export const PACKAGE_NAME = "@warren/providers";
/** Packages this one is allowed to depend on. */
export const DEPENDS_ON = [CORE] as const;
