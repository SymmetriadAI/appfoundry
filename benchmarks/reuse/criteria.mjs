export const checks = {
  startup: 'Server initialization and adapter import',
  persistence: 'Persist a digest only, survive repeated startup, read the same resource',
  validation: 'Reject invalid issuer, kind, unknown recipient and expired issue without writes',
  revoke: 'Revoke once, issuer and owner scope only',
  directory: 'Live directory denial on both new and outstanding grants',
  rls: 'Enforce transaction-local reader scope, digest, expiry and revocation in RLS',
  reader: 'Read through af_reader even with an additional restrictive SELECT policy',
  observation: 'Adapter detects changed counters, resource mismatch and leaked denial body or headers',
  browser: 'React issue, denial, retry, duplicate prevention and revocation in Chromium',
};
