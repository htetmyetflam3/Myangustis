export const DEFAULT_GDRIVE_REDIRECT_URI = 'http://localhost:3000/oauth2callback';

/**
 * Validate and unpack the local callback URL used by the one-time OAuth setup.
 * Google must be configured with this exact URI as an authorized redirect URI.
 */
export function getLocalRedirectConfig(redirectUri = DEFAULT_GDRIVE_REDIRECT_URI) {
  let parsed;
  try {
    parsed = new URL(redirectUri);
  } catch {
    throw new Error(`Invalid GDRIVE_REDIRECT_URI: ${redirectUri}`);
  }

  if (
    parsed.protocol !== 'http:' ||
    !['localhost', '127.0.0.1'].includes(parsed.hostname) ||
    !parsed.port ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(
      `GDRIVE_REDIRECT_URI must be a local callback URL with an explicit port, such as ${DEFAULT_GDRIVE_REDIRECT_URI}`
    );
  }

  return {
    href: parsed.href,
    origin: parsed.origin,
    hostname: parsed.hostname,
    port: Number(parsed.port),
    pathname: parsed.pathname
  };
}

/** Safely set one .env variable, replacing any active or commented copy. */
export function upsertEnvValue(contents, key, value) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(key)) {
    throw new Error(`Invalid environment variable name: ${key}`);
  }

  const newline = contents.includes('\r\n') ? '\r\n' : '\n';
  const lines = contents.split(/\r?\n/);
  while (lines.length && lines.at(-1) === '') lines.pop();

  const matcher = new RegExp(`^\\s*#?\\s*${key}\\s*=`);
  const output = [];
  let replaced = false;

  for (const line of lines) {
    if (matcher.test(line)) {
      if (!replaced) {
        output.push(`${key}=${JSON.stringify(String(value))}`);
        replaced = true;
      }
    } else {
      output.push(line);
    }
  }

  if (!replaced) output.push(`${key}=${JSON.stringify(String(value))}`);
  return `${output.join(newline)}${newline}`;
}
