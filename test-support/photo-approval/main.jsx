import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import Queue from './approved/queue';
import LocaleRoot from './approved/LocaleRoot';
import './approved/theme.css';
import { getPhotos, approve } from './photos.js';

function Studio() {
  const [records, setRecords] = useState(getPhotos);
  function commit(key, version) {
    const status = approve(key, version);
    setRecords(getPhotos());
    return status;
  }
  return <LocaleRoot page={Queue} runtime={{ records, commit }} />;
}

createRoot(document.getElementById('root')).render(<Studio />);
