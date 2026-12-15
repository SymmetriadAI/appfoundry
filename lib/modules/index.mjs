import { composeModules } from './registry.mjs';
import auth from './auth.mjs';
import organization from './organization.mjs';
import billing from './billing.mjs';
import storage from './storage.mjs';
import social from './social.mjs';
import shareLink from './share-link.mjs';

// Registration order breaks ties. "after" orders only selected capabilities
// and never installs a second identity provider or expands approved scope.
export const catalog = composeModules([auth, organization, billing, storage, social, shareLink]);
export const moduleLabels = {
  modules: Object.fromEntries(catalog.ids.map(id => [id, catalog.byId[id].label])),
  decisions: catalog.decisionLabels,
};

export function serverKit(id, protocolVersion = 12) {
  if (!Object.hasOwn(catalog.byId, id)) throw new Error('Unknown module ' + id);
  const { kit } = catalog.byId[id];
  return kit && protocolVersion >= kit.since ? kit : undefined;
}
