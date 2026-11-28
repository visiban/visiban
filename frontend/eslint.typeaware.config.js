// #2527: the type-aware half of the Sonar-mirroring lint rules, run by
// `npm run lint:typeaware` and the frontend-lint-typeaware CI job.
//   typescript:S9383 floating promise -> @typescript-eslint/no-floating-promises
// It is a separate config, not a block in eslint.config.js, because the rule
// needs the TypeScript program (parserOptions.projectService), and building it
// for all of src/ costs several times the memory of the untyped lint: under
// frontend-lint's 1024 MB heap cap the combined run dies with "Reached heap
// limit". Splitting keeps `npm run lint` (and editors) on the fast untyped
// parse and gives this rule its own measured heap. Only this one rule is
// enabled here; every other rule is in eslint.config.js.
//
// This is the main run: src/ minus the allowDefaultProject files, which
// eslint.typeaware.defaultproject.config.js lints in a second process (#2532).
// Rules and plugins live in eslint.typeaware.base.js.
// See docs/development/sonarcloud.md#sonar-rules-mirrored-in-eslint.
import { typeAwareConfig } from './eslint.typeaware.base.js'

export default typeAwareConfig('main')
