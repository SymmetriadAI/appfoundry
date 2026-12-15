import { flowJourney } from './user-flows.mjs';

// Executable examples, scoped to the two gallery pilots. These expectations
// belong to the sample products, not to every consumer or business application.
export function galleryRules(brief, team) {
  const actor = team ? 'team' : 'person';
  const bind = (name, ...refs) => ({ feature: actor + '-' + name, refs });
  brief.assurance.industry = team ? {
    'tob-member-revocation': bind('revoke', 'journey:revoked:bytes'),
    'tob-checkout-tenant': bind('subscribe', 'journey:switch:other-grants', 'journey:switch:payer-grants'),
    'tob-entitlement-replay': bind('subscribe', 'journey:stale:grants'),
    'tob-otp-replay': bind('login', 'journey:replay:sessions'),
  } : {
    'toc-follow-generation': bind('approve', 'profile:notices', 'profile:pending', 'profile:readable', 'profile:reverse'),
    'toc-private-media': bind('read', ...['original','thumbnail','metadata','listed'].map(key => 'journey:revoked:' + key)),
    'toc-feed-cursor': bind('feed', 'journey:blocked:visible'),
    'toc-otp-replay': bind('login', 'journey:replay:sessions'),
  };
  const journey = (id, given, event, outcome, facts) => ({ id, actor, given, event, outcome, effects: {}, facts });
  function set(name, facts, negative, checks, journeys = []) {
    const rule = brief.assurance.rules.find(r => r.feature === actor + '-' + name);
    const edge = rule.exceptions[0];
    const edgeRef = key => 'edge:' + edge.edge + ':' + key;
    rule.facts = facts;
    edge.facts = negative;
    rule.checks = { ...checks, 'risk-feedback': [edgeRef('feedback')] };
    if (negative.feedback && !checks.denial) rule.checks.failure ??= [edgeRef('feedback')];
    if (journeys.length) rule.journeys = journeys;
    return rule;
  }

  set('login', { own: true }, { sessions: 0, feedback: 'expired' }, {
    identity: ['success:own', 'edge:1:sessions'], duplicates: ['journey:replay:sessions'],
    'risk-auth': ['journey:replay:sessions'],
  }, [journey('replay', ['issue-code','use-code','new-session'], 'reuse-code', 'deny', { sessions: 0 })]);

  if (brief.assurance.rules.some(rule => rule.feature === actor + '-link')) {
    const opened = ['issue-recipient-link', 'open-as-recipient', 'save-preview-and-download'];
    set('link', { correct: true }, { metadata: false, feedback: 'denied' }, {
      permission: ['success:correct', 'journey:revoked:readable'],
      visibility: ['success:correct', 'journey:revoked:metadata'], denial: ['edge:1:metadata'],
      'link-recipient': ['journey:access-lost:readable'], 'link-expiry': ['journey:expired:readable'],
      'risk-share-link': ['journey:revoked:readable'],
      'risk-link-derivatives': ['journey:revoked:download-bytes', 'journey:revoked:preview-bytes'],
    }, [
      journey('revoked', [...opened, 'revoke-from-owner-session'], 'reopen-all-urls', 'deny',
        { readable: false, metadata: false, 'download-bytes': 0, 'preview-bytes': 0 }),
      journey('expired', [...opened, 'advance-to-expiry'], 'reopen-link', 'deny', { readable: false }),
      journey('access-lost', [...opened, team ? 'remove-member' : 'switch-account'], 'reopen-link', 'deny', { readable: false }),
    ]);
  }

  const revoked = team ? journey('revoked', ['publish','grant-read','save-links','remove-member'],
    'reopen', 'deny', { original: false, thumbnail: false, metadata: false, listed: false }) :
    flowJourney('blocked-media-links', actor, 'revoked');
  const media = { permission: ['success:authorized','journey:revoked:listed'],
    visibility: ['success:original','success:thumbnail','journey:revoked:metadata'],
    revocation: ['journey:revoked:original','journey:revoked:thumbnail'],
    'risk-storage': ['journey:revoked:thumbnail','journey:revoked:original'],
    ...(!team && { 'risk-private-media': ['journey:revoked:listed','journey:revoked:metadata','journey:revoked:original'] }) };
  const readable = { authorized: true, original: true, thumbnail: true };
  set('read', readable, { bytes: 0, metadata: false, feedback: 'denied' }, {
    ...media, denial: ['journey:revoked:metadata','journey:revoked:original'],
  }, [revoked]);
  set('upload', { ...readable, photos: 1 }, { photos: 0, feedback: 'size-limit' }, {
    ...media, limits: ['edge:1:photos','journey:limit:photos','journey:wrong-type:photos'],
    duplicates: ['journey:lost-response:files'], retention: ['success:original','success:thumbnail',
      'journey:removed:bytes','journey:removed:preview-bytes','journey:removed:metadata'],
    failure: ['edge:1:feedback','journey:lost-response:files'],
  }, [revoked,
    flowJourney('upload-retry', actor, 'lost-response'),
    { ...journey('limit', ['jpeg-at-limit'], 'publish', 'accept', { photos: 1 }), effects: { photo: 'write' } },
    journey('wrong-type', ['non-jpeg'], 'publish', 'reject', { photos: 0 }),
    flowJourney('deleted-file-links', actor, 'removed'),
  ]);
  if (!team) {
    set('feed', { ordered: true, authorized: true }, { visible: false, feedback: 'denied' }, {
      permission: ['success:authorized','edge:1:visible'], visibility: ['success:ordered','journey:blocked:visible'],
      denial: ['edge:1:feedback'], relationship: ['journey:blocked:visible'], 'risk-social': ['journey:blocked:visible'],
    }, [flowJourney('blocked-feed-cursor', actor, 'blocked')]);
    set('request', { pending: 1, readable: false }, { pending: 0, feedback: 'unavailable' }, {
      relationship: ['success:pending','success:readable'], duplicates: ['journey:repeat:pending'],
      'risk-social': ['journey:blocked:pending'],
    }, [journey('repeat', ['request'], 'request', 'accept', { pending: 1 }),
      journey('blocked', ['open-form','author-blocks'], 'request', 'deny', { pending: 0 })]);
    const approval = set('approve', { readable: true, notices: 1, pending: 0 }, { readable: false, feedback: 'denied' }, {
      relationship: ['profile:readable','profile:pending'], duplicates: ['profile:notices'],
      failure: ['profile:pending','profile:feedback'], 'risk-social': ['profile:reverse','profile:readable'],
    });
    approval.profile = 'follow-approval';
    approval.checks['risk-feedback'] = ['profile:feedback'];
    set('unfollow', { visible: false }, { changed: false, feedback: 'sign-in' }, {
      relationship: ['success:visible','journey:repeat:reverse'], duplicates: ['journey:repeat:changed'],
      'risk-social': ['journey:repeat:reverse'],
    }, [journey('repeat', ['mutual','unfollow'], 'unfollow', 'accept', { reverse: 'approved', changed: false })]);
    set('block', { visible: false, notices: 0 }, { notices: 0, feedback: 'unavailable' }, {
      relationship: ['success:visible','success:notices','journey:repeat:reverse'],
      duplicates: ['journey:repeat:changed'], 'risk-social': ['journey:repeat:reverse'],
    }, [journey('repeat', ['mutual','block'], 'block', 'accept', { reverse: 'none', changed: false })]);
    return;
  }
  set('subscribe', { team: true, personal: false }, { grants: 0, feedback: 'retry' }, {
    payer: ['success:team','success:personal','journey:switch:other-grants'],
    entitlement: ['edge:1:grants','journey:stale:grants'], duplicates: ['journey:repeat:checkouts'],
    'risk-billing': ['journey:stale:grants'], 'risk-team-billing': ['journey:switch:other-grants'],
  }, [
    flowJourney('checkout-retry', actor, 'repeat'),
    flowJourney('refund-late-payment', actor, 'stale'),
    flowJourney('checkout-workspace-switch', actor, 'switch'),
  ]);
  for (const [name, fact, failure, feedback, prior, event] of [
    ['create','teams','teams','sign-in','create-team','retry-same-request'],
    ['invite','invites','extra-invites','already-member','invite','invite-again'],
    ['accept','memberships','memberships','invalid-invite','accept-invite','reopen-invitation'],
    ['revoke','removals','removals','denied','remove-reader','remove-again'],
  ]) {
    set(name, { [fact]: 1 }, { [failure]: 0, feedback }, {
      membership: ['success:' + fact, 'journey:revoked:bytes'], duplicates: ['journey:repeat:' + fact],
      'risk-organization': ['journey:revoked:bytes'],
    }, [
      journey('repeat', [prior, event], 'read-team', 'accept', { [fact]: 1 }),
      flowJourney('revoked-member-link', actor, 'revoked'),
    ]);
  }
}
