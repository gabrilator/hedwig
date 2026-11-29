import type { LayoutServerLoad } from './$types';
import { siteOrigin } from '$lib/server/blog';

export const load: LayoutServerLoad = async ({ url }) => ({ origin: siteOrigin(url.origin) });
