// marker-photo-upload: a signed-in party member (or Home owner) sends ONE optimized JPEG (<= 300 KB); validated, written to the private bucket under a random key, committed by the database. Rules: ../_shared/marker-photo-handlers.js.
// Supabase edge function (see ../_shared/marker-photo-handlers.js for the rules and tests/marker-photo-fn-unit.mjs for the tests). The service-role key and URL are supplied by the platform.
// Storage: the PRIVATE bucket 'marker-photos' (no storage policies exist, so only this service-role code can reach it).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleUpload } from '../_shared/marker-photo-handlers.js';

const BUCKET = 'marker-photos';

Deno.serve((req: Request) => {
  const url = Deno.env.get('SUPABASE_URL')!;
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const rpc = async (fn: string, args: Record<string, unknown>) => { const { data, error } = await admin.rpc(fn, args); if (error) throw new Error(error.message); return data; };
  return handleUpload(req, {
    getUser: async (authorization: string) => { const { data, error } = await createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } }).auth.getUser(); return error ? null : data.user; },
    rpc,
    storage: {
      put: async (key: string, bytes: Uint8Array, mime: string, upsert = false) => { const { error } = await admin.storage.from(BUCKET).upload(key, bytes, { contentType: mime, upsert }); if (error) throw new Error(error.message); },
      get: async (key: string) => { const { data, error } = await admin.storage.from(BUCKET).download(key); if (error || !data) return null; return { bytes: new Uint8Array(await data.arrayBuffer()) }; },
      remove: async (keys: string[]) => { const { error } = await admin.storage.from(BUCKET).remove(keys); if (error) throw new Error(error.message); },
    },
    env: { cleanupSecret: Deno.env.get('MARKER_PHOTO_CLEANUP_SECRET') ?? '' },
  });
});
