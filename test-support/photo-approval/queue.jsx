import { useState } from 'react';

export default function Queue({ locale, setLocale, runtime }) {
  const [status, setStatus] = useState('default');
  const en = locale === 'en';
  const pending = runtime.records.filter(row => row.state === 'pending');
  const items = runtime.records.slice().reverse();
  async function approve(row) {
    const result = await runtime.commit(row.key, row.version, 'approved');
    setStatus(result === 200 ? 'approved' : 'error');
  }
  return <main data-af-page="queue">
    <nav data-locale-switcher>
      <button onClick={() => setLocale('zh-CN')}>中文</button>
      <button onClick={() => setLocale('en')}>English</button>
    </nav>
    <h1>{en ? 'Photo approvals' : '审核照片'}</h1>
    <section data-af-region="photos" data-af-feature="approve-photo" data-af-state={status}>
      <p>{en ? 'Pending' : '待审核'} <output aria-label={en ? 'Pending' : '待审核'}>{pending.length}</output></p>
      <div className="rows">{items.map((row, slot) =>
        <article key={row.key}>
          <strong>{en ? 'Photo ' : '照片 '}{row.label}</strong>
          <button data-primary-action={slot === 0 || undefined} disabled={row.state !== 'pending'}
            onClick={() => approve(row)}>
            {row.state === 'pending' ? (en ? 'Approve ' : '批准 ') : (en ? 'Approved ' : '已批准 ')}{row.label}
          </button>
        </article>)}</div>
      <p aria-live="polite" data-af-feedback={status}>{status === 'error' ? (en ? 'Storage full. Retry.' : '存储空间不足，请重试。') :
        status === 'approved' ? (en ? 'Saved on this device' : '已在本机保存') : (en ? 'Select a pending photo' : '选择一张待审核的照片')}</p>
    </section>
  </main>;
}
