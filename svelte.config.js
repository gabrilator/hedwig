import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  kit: {
    adapter: adapter({ out: 'build' }),
    // The form-origin check lives in hooks.server.ts (csrfBlocked): same rule as SvelteKit's, except the unsubscribe page,
    // where mail clients POST the one-click with no Origin and people click from the tracking host.
    csrf: { trustedOrigins: ['*'] },
    // Open tabs ask once a minute whether a new build is out: the next link click then loads it, and the layout asks to
    // reload before saving, so a tab from before a deploy does not keep running old page code.
    version: { pollInterval: 60_000 }
  }
};
export default config;
