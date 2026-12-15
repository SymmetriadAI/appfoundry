export default {
  id: 'storage', label: { 'zh-CN': '文件存储', en: 'File storage' },
  after: ['auth', 'organization'], terms: ['私密照片', '私密图片', '私有文件', '上传图片', '文件上传', '图片上传', '下载原图', '签名链接', 'private photo', 'private file', 'file upload', 'upload photo', 'upload image', 'signed url'],
  decisions: {
    visibility: { question: '原文件和缩略图分别允许谁访问？', label: { 'zh-CN': '可见范围', en: 'Visibility' } },
    revocation: { question: '权限撤销或文件删除后，旧链接可以继续使用多久？', label: { 'zh-CN': '撤销访问', en: 'Access revocation' } },
  },
  provider: 'Supabase private Storage with an authorized user or organization ownerKind, scopeId and objectId. Match all three in per-request policy checks. Use short-lived signed URLs only if the revocation window allows it.',
  exports: 'uploadPrivate, downloadPrivate',
  test: 'Use overlapping owner IDs in separate namespaces where applicable. Exercise object and metadata reads before and after permission loss, including old URLs and derivatives within the agreed window. Verify actual bytes or denial.',
  risk: 'After revocation, exercise an existing private URL and its derivatives under the agreed expiry policy.',
  kinds: ['upload'],
  combinations: [{ id: 'private-media', with: ['social'], risk: 'After loss of social access, check feed, detail and previously obtained media independently.' }],
  kit: { peer: '@supabase/supabase-js', mutation: ['upsert: false', 'upsert: null'] },
  parts: {
    adapter: { 'private-bytes': 'bytes' },
    ui: 'UploadForm({types: MIME[], maxBytes, upload(file), labels: file/upload})',
    migration: 'Private object metadata, independent of the bucket provider.',
    policy: 'Personal owner or authorized organization metadata. Authorize the bytes separately.',
  },
  scenarios: { shared: [
    ['foreign-private-object', 'deny', { 'private-bytes': 0 }],
    ['revoked-private-read', 'deny', { 'private-bytes': 0 }],
  ] },
};
