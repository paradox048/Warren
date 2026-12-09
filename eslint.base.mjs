// Shared ESLint rules for the packages under packages/.
import js from "@eslint/js";
import tseslint from "typescript-eslint";

/**
 * @param {string[]} forbidden Workspace packages this package must not import.
 * @param {string} why Message shown when the rule is broken.
 */
export function packageConfig(forbidden, why) {
  return tseslint.config(
    { ignores: ["dist/**", "coverage/**"] },
    js.configs.recommended,
    ...tseslint.configs.strict,
    {
      rules: {
        "@typescript-eslint/no-explicit-any": "error",
        "@typescript-eslint/consistent-type-imports": "error",
        "no-restricted-imports": [
          "error",
          {
            patterns: forbidden.map((name) => ({
              group: [name, `${name}/*`],
              message: why,
            })),
          },
        ],
      },
    },
  );
}
