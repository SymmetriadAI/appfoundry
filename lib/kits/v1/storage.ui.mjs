'use client';
import { createElement as h } from 'react';
import { ActionForm } from './form.ui.mjs';

export function UploadForm({ upload, types, maxBytes, labels, className }) {
  return h(ActionForm, { labels, label: labels.upload, className, reset: true,
    action: data => {
      const file = data.get('file');
      if (!types.includes(file.type) || !file.size || file.size > maxBytes) throw new Error('Invalid file');
      return upload(file);
    } },
  h('label', null, labels.file, h('input', { name: 'file', type: 'file', accept: types.join(','), required: true })));
}
