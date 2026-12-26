import { OAuth2Client, CodeChallengeMethod } from 'google-auth-library';

export function createGoogleProvider(config) {
  const configured = Boolean(config.googleClientId && config.googleClientSecret);
  const callback = `${config.origin}/auth/google/callback`;
  const client = new OAuth2Client({
    clientId: config.googleClientId,
    clientSecret: config.googleClientSecret,
    redirectUri: callback,
  });
  return {
    configured,
    async authorization({ state, nonce }) {
      const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
      const url = client.generateAuthUrl({
        scope: ['openid', 'email', 'profile'],
        state,
        nonce,
        prompt: 'select_account',
        code_challenge_method: CodeChallengeMethod.S256,
        code_challenge: codeChallenge,
      });
      return { url, codeVerifier };
    },
    async identity(code, { codeVerifier }) {
      const { tokens } = await client.getToken({ code, codeVerifier, redirect_uri: callback });
      if (!tokens.id_token) throw new Error('Missing ID token');
      const ticket = await client.verifyIdToken({
        idToken: tokens.id_token,
        audience: config.googleClientId,
      });
      // Google API access and refresh tokens are deliberately not persisted.
      return ticket.getPayload();
    },
  };
}
