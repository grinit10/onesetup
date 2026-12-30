// Dependency installs, source checkouts, and npm exec do not change agent settings.
const globalInstall = process.env.npm_config_global ?? process.env.NPM_CONFIG_GLOBAL;
if (process.env.npm_lifecycle_event === 'postinstall' && /^(?:true|1)$/iu.test(globalInstall ?? '') &&
    process.env.ONESETUP_CONTEXT_DISABLE !== '1') {
  try {
    const { enableDefaultContext } = await import('../dist/commands/context.js');
    for (const warning of await enableDefaultContext()) console.warn(`onesetup context: ${warning}`);
    const { upgradeWatcher } = await import('../dist/commands/watch.js');
    await upgradeWatcher();
  } catch (error) {
    // The CLI is still usable if a client config is malformed or the backend is unavailable.
    console.warn(`onesetup context: ${error instanceof Error ? error.message : String(error)}`);
  }
}
