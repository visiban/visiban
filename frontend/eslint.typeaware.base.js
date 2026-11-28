// Shared by eslint.typeaware.config.js (the main run) and
// eslint.typeaware.defaultproject.config.js (the allowDefaultProject run), so
// the two runs enforce exactly the same rule set. See #2527 and #2532, and
// docs/development/sonarcloud.md#sonar-rules-mirrored-in-eslint.
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import security from 'eslint-plugin-security'
import jsxA11y from 'eslint-plugin-jsx-a11y'
import unicorn from 'eslint-plugin-unicorn'
import { defineConfig, globalIgnores } from 'eslint/config'

// Files that share a stem with a .ts file (cardPeek.test.tsx next to
// cardPeek.test.ts), so tsc and thus the project service skip them. They only
// parse through the default project, which opens a second TypeScript program
// on top of the main one, so they run alone in their own process (#2532),
// excluded from the others. Entries must be under src/test/ (the default-project
// script lints that directory, filtered to this list). Add a file here when
// `npm run lint:typeaware` reports a parse error saying it is "not found by
// the project service".
export const DEFAULT_PROJECT_FILES = ['src/test/cardPeek.test.tsx']

// `mode: 'main'` lints src/ minus DEFAULT_PROJECT_FILES with the project
// service; `mode: 'defaultProject'` lints only DEFAULT_PROJECT_FILES.
export function typeAwareConfig(mode) {
  const defaultProject = mode === 'defaultProject'
  return defineConfig([
    globalIgnores(['dist', '.vite', ...(defaultProject ? [] : DEFAULT_PROJECT_FILES)]),
    {
      files: defaultProject ? DEFAULT_PROJECT_FILES : ['src/**/*.{ts,tsx}'],
      // Registered (no rules enabled) so an eslint-disable comment naming one of
      // their rules resolves instead of failing with "Definition for rule ...
      // was not found". Add a plugin here when eslint.config.js gains one.
      plugins: {
        '@typescript-eslint': tseslint.plugin,
        'react-hooks': reactHooks,
        'react-refresh': reactRefresh,
        security,
        'jsx-a11y': jsxA11y,
        unicorn,
      },
      languageOptions: {
        parser: tseslint.parser,
        parserOptions: {
          projectService: defaultProject ? { allowDefaultProject: DEFAULT_PROJECT_FILES } : true,
          tsconfigRootDir: import.meta.dirname,
        },
      },
      // Files carry eslint-disable comments for rules this config does not
      // enable (react-hooks, jsx-a11y, ...). Those are only meaningful to
      // eslint.config.js, which reports its own unused directives, so do not
      // report them here.
      linterOptions: { reportUnusedDisableDirectives: 'off' },
      rules: {
        '@typescript-eslint/no-floating-promises': 'error',
      },
    },
  ])
}
