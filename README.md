# The Ibn Awf Framework

Two sample Bengali Markdown lessons demonstrate a static reader and browser-local study tools. The reader renders as HTML. Highlights, their automatic bookmarks, manual bookmarks, notes, and reading progress use IndexedDB in the current browser profile. The finished-reading flag is explicit and the reader remembers the last section separately.

## Run locally

Use Node.js 24 and pnpm 11.25.0. From this `website` directory, run the following.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the localhost URL printed by Astro. For a production-like check of project paths, run these commands and use the `/ibn-awf-framework/` path on Astro’s preview server.

```sh
pnpm check
SITE_BASE=/ibn-awf-framework pnpm build
SITE_BASE=/ibn-awf-framework pnpm preview
```

## Add a lesson

Copy a sample from `src/content/lessons/`. Give the copy a new stable `id`, URL `slug`, title, summary, category, order, tags, and estimated minutes. Start with `status: draft` and `contentRevision: 1`. Draft lessons appear in local development. Set `status: published` when ready to include the lesson in a production build.

Keep each `sections` entry in the same order as its level-two heading. Place the corresponding section marker before the heading and a block marker before each passage. The build creates the heading's block ID from the section ID.

```markdown
<!-- section: identify-a-customer -->

## গ্রাহককে চিহ্নিত করুন

<!-- block: observe-a-purchase -->

গ্রাহক কীভাবে সিদ্ধান্ত নেন তা পর্যবেক্ষণ করুন।
```

Keep lesson, section and block IDs unchanged when revising a published lesson. Increment `contentRevision` when the reader text changes. If a block ID must change, preserve its old ID as an alias, as in `<!-- block: new-passage aliases: original-passage -->`. Use app-relative Markdown links beginning with `/learn/` for other lessons. The build prefixes those links with the Pages base path. Use `<span lang="ar" dir="rtl">…</span>` for Arabic inline text.

## Publish to GitHub Pages

1. Use the contents of `website/` as the root of a GitHub repository, for example `ibn-awf-framework`. The workflow is at `.github/workflows/pages.yml` relative to that root.
2. Set **Settings → Pages → Build and deployment → Source** to **GitHub Actions**.
3. Push to `main` or run **Build and deploy GitHub Pages** from the Actions tab. The workflow uses the Pages origin and base path. GitHub publishes the `dist/` artifact.
4. Open the URL shown on the deployment. Refresh a nested lesson and check that assets, lesson links, and local saves work on that URL.

Public lesson content is packaged into the artifact. Personal data is scoped to the browser profile and site origin. Use the backup in Settings to move your personal data between the local preview and the deployed site, or to another browser. Keep personal backup JSON out of the repository.

## Public highlights and notes

Each lesson can show annotations that readers explicitly publish. Reading the public list requires no sign-in. Publishing uses a Firebase guest identity so the same browser can withdraw its own publication. Editing a private copy requires explicitly publishing the updated copy. The public list and annotation placement use lesson and section IDs shared with the reader.

Use a dedicated Firebase project on the Spark plan. Enable Anonymous Authentication, create the default Firestore Standard database in production mode, and publish `firestore.rules` before enabling the site. Register a Firebase web app and copy its public API key, project ID and app ID into GitHub Actions repository variables named `PUBLIC_FIREBASE_API_KEY`, `PUBLIC_FIREBASE_PROJECT_ID`, and `PUBLIC_FIREBASE_APP_ID`. These are web SDK identifiers. The Firestore rules govern access. The Pages build reads the variables and enables public annotations when all three are present.

For local integration testing, start Firebase Auth and Firestore emulators in a separate terminal and use a demo project.

```sh
firebase emulators:start --only auth,firestore --project demo-ibn-awf-community
PUBLIC_FIREBASE_USE_EMULATORS=true pnpm dev
```

## Dashboard artwork

The built-in ImageGen tool created [the study-books illustration](public/images/study-books.jpg) for the dashboard. It is served with the site.

> Use case: stylized-concept. Create a wide 3:2 editorial still-life illustration for the right side of a premium dark green Bengali business-study dashboard hero. A large open cream notebook angled toward camera, faint abstract ruled lines only, sits over two dark emerald clothbound books, one ochre ribbon, with a simple vintage brass fountain pen. Add a single thin olive sprig. Background is uniformly deep forest green #123f35, edges especially dark flat emerald with no border; one understated soft olive arch of light behind the books. Classic editorial gouache blended with paper grain, rich tactile material and elegant composition, confident modern publication art. Keep this high-contrast and recognizable at 400px wide, objects fill the majority of the image. No people, no lettering, no logos, no numerals, no watermark, no extra objects.
