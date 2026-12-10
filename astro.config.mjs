import { unified } from '@astrojs/markdown-remark';
import { defineConfig } from 'astro/config';
import { lessonBlocks } from './src/lib/lesson-blocks.mjs';

const base = process.env.SITE_BASE || '/';

export default defineConfig({
  site: process.env.SITE_URL || undefined,
  base,
  // Rendered Markdown contains base-dependent links.
  cacheDir: `./node_modules/.astro/${Buffer.from(base).toString('base64url')}`,
  output: 'static',
  trailingSlash: 'always',
  devToolbar: { enabled: false },
  markdown: { processor: unified({ remarkPlugins: [[lessonBlocks, { base }]] }) },
});
