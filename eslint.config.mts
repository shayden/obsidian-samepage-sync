import tseslint from 'typescript-eslint';
import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";
import { globalIgnores } from "eslint/config";
import { fileURLToPath } from "node:url";

export default tseslint.config(
	{
		languageOptions: {
			globals: {
				...globals.browser,
				// Obsidian-provided globals for popout-window compatibility.
				// `activeDocument` resolves to the focused document (main or
				// popout) and `activeWindow` to the focused window. The lint
				// rules in `eslint-plugin-obsidianmd` push code toward these
				// over the bare `document` / `window`.
				activeDocument: "readonly",
				activeWindow: "readonly",
			},
			parserOptions: {
				projectService: {
					allowDefaultProject: [
						// These linted files live outside the plugin's TypeScript project.
						'eslint.config.mts',
						'jest.config.cjs',
						'jest.e2e.config.cjs',
						'jest.integration.config.cjs',
						'manifest.json',
						'src/shims/setimmediate.cjs',
					]
				},
				tsconfigRootDir: fileURLToPath(new URL('.', import.meta.url)),
				extraFileExtensions: ['.json']
			},
		},
	},
	...obsidianmd.configs.recommended,
	globalIgnores([
		"node_modules",
		"dist",
		"coverage",
		"tests",
		"esbuild.config.mjs",
		"eslint.config.js",
		"commitlint.config.js",
		"versions.json",
		"main.js",
		"scripts/version.mjs",
	]),
	// Enable sentence-case with MinIO as a recognized brand
	{
		files: ["src/**/*.ts"],
		rules: {
			"obsidianmd/ui/sentence-case": ["warn", {
				brands: ["MinIO"],
			}],
			// Imports stay at the top: a stray mid-file import hides a module's real dependencies.
			"import/first": "error",
		},
	},
	// Fork boundary: only the composition root (main.ts, settings.ts) may import
	// samepage/; everything else reaches it through storage/ProviderProfile.
	// (import/no-restricted-paths needs a TypeScript resolver this config lacks.)
	{
		files: ["src/*/**/*.ts"],
		ignores: ["src/samepage/**"],
		rules: {
			"no-restricted-imports": ["error", {
				patterns: [{
					regex: "(^|/)samepage(/|$)",
					message: "Reach provider-specific behaviour through storage/ProviderProfile.",
				}],
			}],
		},
	},
);
