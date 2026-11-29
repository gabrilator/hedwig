import { error } from '@sveltejs/kit';
import { ObjectId } from 'mongodb';
import type { RequestHandler } from './$types';
import { cols, getDb } from '$lib/server/db';

/** A blog image. The id never changes content, so it is cached for a year. */
export const GET: RequestHandler = async ({ params }) => {
  const m = params.file.match(/^([a-f0-9]{24})\.[a-z]+$/);
  if (!m) error(404, 'Not found');
  const doc = await cols(await getDb()).media.findOne({ _id: new ObjectId(m[1]) });
  if (!doc) error(404, 'Not found');
  return new Response(new Uint8Array(doc.data.buffer), {
    headers: {
      'content-type': doc.contentType,
      'content-length': String(doc.size),
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"
    }
  });
};
