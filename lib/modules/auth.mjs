export default {
  id: 'auth', label: { 'zh-CN': '账户与登录', en: 'Accounts and sign-in' },
  after: [], terms: ['登录', '登陆', '注册账号', '验证码登录', '邮箱验证码', '短信验证码', '验证码验证', '校验验证码', '身份认证', 'verify otp', 'log in', 'sign in', 'signin', 'login', 'sign up', 'email otp', 'oauth'],
  decisions: {
    identity: { question: '用哪种方式验证身份，谁可以注册或首次登录？', label: { 'zh-CN': '身份验证', en: 'Identity verification' } },
  },
  provider: 'Supabase Auth or incumbent session provider. Distinguish email/SMS OTP from bot protection.',
  exports: 'emailCode, verifyEmailCode, requireUser',
  test: 'Exercise the real session boundary. Reject expired credentials and replay where applicable. Check that logout denies subsequent protected reads.',
  risk: 'Try an expired, consumed or revoked credential and re-read the protected result.',
  kit: { peer: '@supabase/supabase-js', mutation: ['shouldCreateUser: allowRegistration === true', 'shouldCreateUser: null'] },
  parts: {
    adapter: { authenticated: 'success', 'session-created': 'changed:sessions' },
    ui: 'EmailCodeForm({send(email), verify(email, code), labels: email/send/code/change/verify})',
  },
  scenarios: { shared: [
    ['missing-session', 'deny', { authenticated: false }],
    ['invalid-credential', 'deny', { 'session-created': false }],
  ] },
};
