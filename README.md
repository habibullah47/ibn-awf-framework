# The Ibn Awf Framework

The Bengali Markdown reader organizes chapters into books and volumes. The sample book has two volumes. Guests keep study data in their browser. Readers signed in with Google can access their private notes and highlights from any device using the same account.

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

## Add a book, volume, or chapter

Add books and their volumes in `src/content/catalog.json`. Give each a stable ID, URL slug, title, summary, and positive order. Book IDs and slugs are unique within the catalog. Volume IDs are unique across books, while volume slugs and order are unique within each book.

Copy a sample chapter from `src/content/lessons/`. Give the copy a new stable `id` and globally unique `slug`. Set `volumeId` to the parent volume's ID and `order` to the chapter number within that volume. Update the title, summary, category, tags, and estimated minutes. Start with `status: draft` and `contentRevision: 1`. Draft chapters appear in local development. In a production build, each published chapter is included in its volume's outline. Publishing the first chapter makes its volume and book visible in the library.

Keep each `sections` entry in the same order as its level-two heading. Place the corresponding section marker before the heading and a block marker before each passage. The build creates the heading's block ID from the section ID.

```markdown
<!-- section: identify-a-customer -->

## গ্রাহককে চিহ্নিত করুন

<!-- block: observe-a-purchase -->

গ্রাহক কীভাবে সিদ্ধান্ত নেন তা পর্যবেক্ষণ করুন।
```

Keep chapter, section and block IDs unchanged when revising a chapter so saved highlights and notes can locate the source passage. Keep published slugs stable so links continue to work. Increment `contentRevision` when the reader text changes. If a block ID must change, preserve its old ID as an alias, as in `<!-- block: new-passage aliases: original-passage -->`. Use app-relative Markdown links beginning with `/learn/` for other chapters. The build prefixes those links with the Pages base path. Use `<span lang="ar" dir="rtl">…</span>` for Arabic inline text.

## Add an assessment

Set the published chapter’s `part` (such as `part-1`), `curriculumSubjectId` (such as `V02.S02`), and `primaryAxisId` from `src/content/study-axes.json`. Use `secondaryAxisIds` for additional subject tags and `required: false` for optional reading.

In `src/content/study-assessments.json`, use the customer problem chapter as the sample for outcomes, quiz items, applied cases, retests, the delayed transfer case, and recall cards. Link each outcome to one axis and a stable section ID. Declare the evidence needed for the outcome, with weights that sum to 1. Rubric criteria are bound to outcomes and have four scoring anchors. Increment the versions of changed assessments, rubrics, scoring policies, or recall prompts when old results cannot be compared with the new version.

The dashboard tracks explicit reading completion, completed evidence coverage, and demonstrated skill separately. Local JSON backup includes these records along with volume selection and review history. The browser stores learner attempts and self-scored work. The published assessment JSON contains example prompts, answer keys, and rubrics for the self-study flow.

## Publish to GitHub Pages

1. Use the contents of `website/` as the root of a GitHub repository, for example `ibn-awf-framework`. The workflow is at `.github/workflows/pages.yml` relative to that root.
2. Set **Settings → Pages → Build and deployment → Source** to **GitHub Actions**.
3. Push to `main` or run **Build and deploy GitHub Pages** from the Actions tab. The workflow uses the Pages origin and base path. GitHub publishes the `dist/` artifact.
4. Open the URL shown on the deployment. Refresh a nested lesson and check that assets, lesson links, and local saves work on that URL.

Public lesson content is packaged into the artifact. Guest study data is scoped to the browser profile and site origin. Use the backup in Settings to move that data to another browser. Keep personal backup JSON out of the repository.

## Private account sync

Enable Google in Firebase Authentication and add the Pages hostname under Authentication settings → Authorized domains. Deploy `firestore.rules` to the same project. The Pages build uses the public Firebase web identifiers described below. Use the project's Firebase auth domain for the Google pop-up.

Google sign-in syncs private notes and highlights per account. Manual bookmarks and reading progress continue to use the browser's store. The account dialog can copy guest notes and highlights into the selected account on request. This adds missing records without replacing account records with the same IDs. The public annotations feature retains its independent guest publishing identity.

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
