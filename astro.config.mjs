// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { unified } from '@astrojs/markdown-remark';

// https://astro.build/config
export default defineConfig({
  site: 'https://legendarium.cc',
  trailingSlash: 'always',
  integrations: [sitemap()],
  markdown: {
    // Без «умных» кавычек: они ставят английские “ ” вместо русских « ».
    processor: unified({ smartypants: false }),
  },
  vite: {
    plugins: [tailwindcss()],
  },
});
