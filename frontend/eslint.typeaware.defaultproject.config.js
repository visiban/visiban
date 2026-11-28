// #2532: the second type-aware run, for the files that only parse through
// parserOptions.projectService.allowDefaultProject. Kept out of
// eslint.typeaware.config.js so the extra TypeScript program they open is
// built in its own process and its heap is freed before the main run starts.
// Same rules as the main run (eslint.typeaware.base.js).
import { typeAwareConfig } from './eslint.typeaware.base.js'

export default typeAwareConfig('defaultProject')
