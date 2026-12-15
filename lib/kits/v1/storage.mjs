// Pass an authenticated user-scoped Supabase client, a private bucket with RLS
// and a server-authorized namespace. Use separate immutable IDs for derivatives.
function key(ownerKind, scopeId, objectId) {
  // User and organization IDs may overlap in a mixed product.
  if (!['user', 'organization'].includes(ownerKind)) throw new Error('Invalid owner kind');
  if (![scopeId, objectId].every(s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s))) {
    throw new Error('Invalid object identity');
  }
  return ownerKind + '/' + scopeId + '/' + objectId;
}

export async function uploadPrivate(client, { bucket, ownerKind, scopeId, objectId, file, maxBytes, types }) {
  const path = key(ownerKind, scopeId, objectId);
  if (!bucket || !Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Array.isArray(types) ||
      !Number.isSafeInteger(file?.size) || file.size <= 0 || file.size > maxBytes || !types.includes(file.type)) {
    throw new Error('File rejected');
  }
  const { data, error } = await client.storage.from(bucket).upload(path, file, {
    upsert: false, contentType: file.type, cacheControl: '0',
  });
  if (error) throw error;
  return data;
}

// Every download is authorized again. Do not persist a public URL.
export async function downloadPrivate(client, { bucket, ownerKind, scopeId, objectId }) {
  const path = key(ownerKind, scopeId, objectId);
  if (!bucket) throw new Error('Missing bucket');
  const { data, error } = await client.storage.from(bucket).download(path);
  if (error) throw error;
  return data;
}
