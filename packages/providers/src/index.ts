import { PACKAGE_NAME as CORE } from "@warren/core";

export * from "./fake";
export * from "./import/index";
export * from "./manual";
export * from "./plaid";
export * from "./snaptrade";
export * from "./types";

export const PACKAGE_NAME = "@warren/providers";
/** Packages this one is allowed to depend on. */
export const DEPENDS_ON = [CORE] as const;
