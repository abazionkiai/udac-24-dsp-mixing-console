import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
import { dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const eslintConfig = [...nextCoreWebVitals, ...nextTypescript, {
  rules: {
    // Allow console diagnostics in this client-side hardware/audio console UI
    "no-console": "off",
    // Next.js <img> is intentional for local static SVG/PNG hardware schematics
    "@next/next/no-img-element": "off",
    // Keep unused-vars as warnings with leading-underscore opt-out so CI catches
    // real mistakes without blocking intentional destructuring/placeholder args
    "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    "react-hooks/exhaustive-deps": "warn",
  },
}, {
  ignores: ["node_modules/**", ".next/**", "out/**", "build/**", "next-env.d.ts", "examples/**", "skills", "desktop/**", "scripts/**", "mini-services/**", "mobile/**", "engine/**", "recordings/**", "upload/**"]
}];

export default eslintConfig;
