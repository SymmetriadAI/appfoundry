// Pass a request-scoped Supabase client. Email OTP requires the token mail template.
function result({ data, error }) {
  if (error) throw error;
  return data;
}

export async function emailCode(client, { email, allowRegistration = false, captchaToken }) {
  return result(await client.auth.signInWithOtp({
    email: email.trim(), options: { shouldCreateUser: allowRegistration === true, captchaToken },
  }));
}

export async function verifyEmailCode(client, { email, token }) {
  const data = result(await client.auth.verifyOtp({ email: email.trim(), token: token.trim(), type: 'email' }));
  if (!data?.session || !data.user?.id) throw new Error('Authentication incomplete');
  return data;
}

// For a server handling bearer tokens. Never fall back to another request's session.
export async function requireUser(client, token) {
  if (typeof token !== 'string' || !token.trim()) throw new Error('Sign-in required');
  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user?.id) throw new Error('Sign-in required');
  return data.user;
}
