import { error } from '@sveltejs/kit';
import { ObjectId } from 'mongodb';
import type { RequestHandler } from './$types';
import { cols, getDb } from '$lib/server/db';
import { contentImage } from '$lib/server/content';

/** An image of the public pages, named by the hash of its bytes (or, for older ones, an id). It never changes, so it is cached for a year. */
export const GET: RequestHandler = async ({ params }) => {
  const m = params.file.match(/^(?:([a-f0-9]{24})|([a-f0-9]{40})-[a-z0-9-]+)\.[a-z]+$/);
  if (!m) error(404, 'Not found');
  const db = await getDb();
  const old = m[1] ? await cols(db).media.findOne({ _id: new ObjectId(m[1]) }) : null;
  const img = m[2] ? await contentImage(db, m[2]) : old && { type: old.contentType, data: new Uint8Array(old.data.buffer) };
  if (!img) error(404, 'Not found');
  return new Response(img.data, {
    headers: {
      'content-type': img.type, 'content-length': String(img.data.length), 'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"
    }
  });
};
