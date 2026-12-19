// Give only the Claude provider the person's real HOME and USER, so it finds their login.
// Without them, take back an earlier opt-in so a kept profile stops using the login.
export function claudeLogin(config, login) {
  const claude = config.agents?.providers?.claude;
  if (!login && claude?.env?.HOME === undefined) return config;
  const { HOME: _home, USER: _user, ...env } = claude?.env ?? {};
  return {
    ...config,
    agents: {
      ...config.agents,
      providers: { ...config.agents?.providers, claude: { ...claude, env: { ...env, ...login } } },
    },
  };
}
