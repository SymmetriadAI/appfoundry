export function getPhotos() {
  return JSON.parse(localStorage.getItem('photos') || '[]');
}

export function approve(key, version) {
  const records = getPhotos();
  const item = records.find(row => row.key === key);
  if (!item || item.state !== 'pending' || item.version !== version) return 409;
  item.state = 'approved';
  item.version++;
  try { localStorage.setItem('photos', JSON.stringify(records)); }
  catch { return 507; }
  return 200;
}
