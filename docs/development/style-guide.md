# Style guide

A page that renders the app's buttons, focus rings, dropdown menus, badges and empty state, with the rule for each.

**Why it matters:** a rule you can see is easier to check than a sentence in `frontend/CLAUDE.md`. It does not replace that file.

## Run it

From `frontend/`:

| Command | Does |
|---|---|
| `npm run dev:style-guide` | Serves the page. Open `/style-guide.html` on the port Vite prints. |
| `npm run build:style-guide` | Builds it into `dist-style-guide/`. CI runs this in `frontend-lint`. |

Use the Light and Dark buttons to switch theme. Press Tab to see the real focus rings.

It is a separate Vite entry. `npm run build` and the container images do not include it, and `tailwind.config.js` keeps its classes out of the app's CSS.

## Add an entry

1. Add a record to `frontend/src/styleguide/entries.ts`: a title, the rule in one or two sentences, and the file and exact heading where the rule is written.
2. Add an example under the same id in `EXAMPLES` in `frontend/src/styleguide/StyleGuide.tsx`.
3. Run `npx vitest run src/test/styleGuide1220.test.tsx`.

Render the real component or class helper. Do not copy one into the style guide.

If the app has no shared component and writes the markup inline, add the class string and its source file to `frontend/src/styleguide/inlineMarkup.ts`, and say so on the page. The test fails when the source no longer contains that string.

The test also fails when a linked file or heading no longer exists. If you rename a heading, update `entries.ts`.

## Not covered

There is no visual-regression check against this page.
