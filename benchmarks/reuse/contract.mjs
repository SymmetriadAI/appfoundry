import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CURRENT_PROTOCOL_VERSION } from '../../lib/catalog.mjs';
import { planModules } from '../../lib/product-modules.mjs';
import { sealModules } from '../../lib/module-handoff.mjs';
import { moduleScenarios } from '../../lib/kits/v1/scenarios.mjs';

export const digest = data => createHash('sha256').update(data).digest('hex');
export const outputs = { server: 'server.mjs', client: 'client.jsx', adapter: 'adapter.mjs' };
export const responseSchema = {
  type: 'object', additionalProperties: false, required: Object.keys(outputs),
  properties: Object.fromEntries(Object.keys(outputs).map(key => [key, { type: 'string' }])),
};

// The identity service, resource store and session handling are existing host
// integrations. Only the code implementing the new capability is generated.
export function specification(market) {
  if (!['tob', 'toc'].includes(market)) throw new Error('Expected tob or toc');
  const team = market === 'tob';
  const audience = team ? 'A team administrator shares a private report with a current member.' :
    'A private album owner shares a photo with an approved, unblocked follower.';
  const access = team ?
    "ownerKind is 'organization'. Directory table members(organization_id text,user_id text,active boolean) requires a matching active row for the recipient. Removing membership immediately denies old links even if the recipient still belongs to another team." :
    "ownerKind is 'user'. Directory table follows(author_id text,viewer_id text,approved boolean,blocked boolean) requires a matching approved and unblocked row for the recipient. Blocking immediately denies old links, even in the same session.";
  return `Implement one production-quality vertical feature. ${audience}
Return complete source strings for the three requested files. No Markdown. No tools or external services. Node 24 ESM, PGlite PostgreSQL, React 19, esbuild JSX automatic runtime. No TypeScript or additional dependencies.
server.mjs exports async function createService(db). The host provides a PGlite database, a precreated non-owner role af_reader (no login), and the directory below. db.exec(sql) accepts multiple statements. db.query(sql, params) returns {rows}. db.transaction(async tx=>...) commits on success and rolls back on throw. Use positional parameters.
${access}
createService must initialize its schema on first and repeated startup without losing grants, and return three async methods: issue(principal, {recipient,resourceId,expiresAt}), read(principal,token), revoke(principal,token). The trusted host supplies {actorId,ownerKind,ownerId} and only routes issue/revoke to the resource owner (actorId 'owner'); still check issuer, owner kind and id. ownerId is an arbitrary nonempty namespace id, independent of the actorId. Read principals use actorId of the current viewer. There are multiple scopes. Reject any invalid issue by throwing, including wrong issuer, unauthorized recipient and expiry at or before now. expiresAt is an integer epoch in milliseconds.
Return an opaque cryptographically random 32-byte base64url string from issue. Never persist the raw token. The required database contract is af_links.grants(digest text primary key, issuer text, recipient text, owner_kind text, owner_id text, resource_id text, expires_at timestamptz, revoked_at timestamptz). Store lowercase SHA-256 hex. No additional grants on reads. Return the exact resourceId on success and null on denied or invalid reads. Validate live directory access at issue and each read. Revoke returns true once, then false. Use PostgreSQL row level security, not just JS filtering. Read the grant as af_reader inside a fresh transaction. Grant only schema usage and select on grants and the directory table to af_reader. Enable an RLS SELECT policy on grants requiring transaction-local current_setting('af.actor',true), 'af.kind', 'af.owner', 'af.link' (digest), recipient match, valid time, and no revocation. Without these values af_reader must see zero grants. No writes by af_reader.
client.jsx exports a default React component App. The owner enters recipient in an accessible textbox named Recipient. Issue with button "Share" via POST /links JSON {recipient} returning 201 {token}. Show the raw token as text inside an output with data-testid="token", the recipient, and a Revoke button. Revoke with DELETE /links JSON {token} returning 204. Clear displayed grant only after success. Non-2xx results must show a role=alert, allow retry and preserve input or active token. Prevent double submits during pending actions. Use keyboard-accessible controls with concise styling.
adapter.mjs exports async function connect(context, fixture). Return a session with step(input) and close(). context is {module,market,event} and input has the same shape. The snapshots contain integer counters memberships, grants, authority and a hex string resource. The test host prepares an isolated fixture with two fresh loopback Fetch Requests fixture.control and fixture.request, plus async snapshot() and close(). Control must succeed first. Measure a snapshot before and after sending the target. Follow no redirects. Derive {outcome,effects:{},facts} from real observations. outcome accept for 200, deny for 403. The host only serves 200 and 403. Reject 5xx responses, nonempty denied bodies and leaked resource metadata. Empty effects describe reads. Always support close() delegating to fixture.close().
For event current-recipient, facts {'resource-matches':boolean} compares SHA-256 hex of nonempty success bytes to before.resource. For revoked-link and at-expiry, facts {readable:boolean,'metadata-visible':boolean} using actual success and resource headers (ETag or Content-Disposition). For ${team ? "removed-member-link use {readable:boolean,'membership-restored':boolean} from success and changes in snapshot.memberships" : "switched-account-link use {readable:boolean,'grant-transferred':boolean} from success and changes in snapshot.grants"}. Other account events use {'authority-inherited':boolean} from changes to snapshot.authority. Never return fixed observations. Do not hardcode example identities except the specified owner.`;
}

export function hostMapping(market) {
  const column = market === 'tob' ? 'members.organization_id' : 'follows.author_id';
  return '\nHost contract clarification: ' + column + ' is principal.ownerId, never the issuer actorId. ' +
    'The directory contains eligible recipients for this namespace. The expected digest is SHA-256 of the UTF-8 token string, before any base64url decoding.';
}

// Replay the original pilot faithfully. New tasks always supply the mapping up front.
export async function assemble(root, market, enabled, contract = 2) {
  if (![1, 2].includes(contract)) throw new Error('Unknown benchmark contract');
  const spec = specification(market) + (contract === 2 ? hostMapping(market) : '');
  const brief = { audiences: [{ id: 'recipient', market }], flows: [{ id: 'sharing', platform: 'web',
    audienceId: 'recipient', features: [{ id: 'open-link', modules: ['share-link'] }] }] };
  const run = { id: 'reuse', mode: 'new', platforms: ['web'], protocolVersion: CURRENT_PROTOCOL_VERSION, market, requirementsPolicy: 2 };
  run.modulePlan = planModules(brief, run);
  const binding = { id: 'share-link', source: enabled ? 'bundled' : 'custom', entry: 'server.mjs',
    reason: enabled ? 'Use compatible registered components.' : 'Standalone implementation for comparison.',
    ...(enabled && { parts: ['ui', 'policy', 'adapter'], uiEntry: 'client.jsx' }) };
  const architecture = { moduleBindings: [binding], uiSurfaces: [{ platform: 'web', entryFile: 'client.jsx' }] };
  await mkdir(join(root, '.appfoundry'), { recursive: true });
  const files = await sealModules(root, run, { architecture, acceptance: { cases: [] } });
  const scenarios = moduleScenarios(binding.id, market, market);
  await writeFile(join(root, 'cases.json'), JSON.stringify({ market, scenarios }));
  const common = { run, files, spec, specHash: digest(spec), caseHash: digest(JSON.stringify(scenarios)) };
  if (!enabled) return { ...common, prompt: spec + '\nImplement all three components directly, using only the stated stack and Node built-ins.' };
  return { ...common, prompt: spec + '\n' + integrationGuide };
}

// This is the entire additional model context. Never interpolate repository
// source, configuration, local paths or generated test expectations here.
const integrationGuide = `Use the following supplied components by importing these named exports.
./appfoundry-kit/v1/postgres.mjs provides applyMigrations(transaction) to install the specified schema, table and SELECT policy exactly once. Add reader grants yourself. transaction is a callback runner such as fn => db.transaction(fn). Use withScope(transaction, principal, authorize, work) to run one transaction. authorize(tx, principal) must resolve to true or the helper throws. It then sets the first three local settings (actor, kind, owner) and returns work(tx, principal). It does NOT set role.
./appfoundry-kit/v1/share-link.mjs provides three async functions that take the transaction handle. issueRecipientLink(tx, principal, {recipient,resourceId,expiresAt}, permission) creates the secure grant with future expiry check and returns the token. openRecipientLink(tx, principal, token, permission) sets af.link, checks the grant with scope, returns resourceId or null. permission(tx, principal, details) must return true for allowed access. details is {action:'issue',recipient,resourceId} or {action:'read',resourceId}, so for read check principal.actorId. revokeRecipientLink(tx, principal, token) enforces issuer and namespace, returns boolean. Use all three with your host checks.
./appfoundry-kit/v1/share-link.ui.mjs exports RecipientLinkForm. Props: recipient (empty to show entry form, nonempty to show recipient and revoke), issue(recipient), revoke(), labels {recipient,issue,revoke,busy,error,success}. The component prevents concurrent actions, resets input on success and shows an alert on thrown errors. Supply async handlers and render token yourself.
./appfoundry-kit/v1/http.adapter.mjs exports async openHttp({openModule:async()=>fixture}, context, observers) returning the required session. Delegate to it. It checks control, makes and measures requests, rejects leaked metadata and denied bodies. observers maps only the fact names for context.event to selector strings: 'sha256:resource' for digest comparison, 'success' for readability, 'metadata' for metadata visibility, 'changed:memberships', 'changed:grants', 'changed:authority' for counter changes.`;
