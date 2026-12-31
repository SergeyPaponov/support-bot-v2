import { createApp } from './api/app.js';
import { readConfig } from './config.js';
import { createLogger } from './observability/log.js';

function start() {
  const config = readConfig();
  const log = createLogger(config);
  log('service.start', 'Starting Support Bot V2');
  log('config.summary', 'Configuration loaded', {
    environment: config.NODE_ENV, format: config.LOG_FORMAT, body_mode: config.LOG_BODY_MODE
  });
  const { app, setReady } = createApp(config, log);
  const server = app.listen(config.PORT, config.HOST, (error?: Error) => {
    if (error) {
      log('service.error', 'Listen failed', { error }, 'ERROR');
      process.exitCode = 1;
      return;
    }
    log('service.listening', 'HTTP listener started', { address: server.address() });
    setReady(true);
  });
  function stop() {
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    setReady(false);
    log('service.shutdown', 'Draining HTTP requests');
    const deadline = setTimeout(() => server.closeAllConnections(), 10000);
    server.close(() => {
      clearTimeout(deadline);
      log('service.stopped', 'HTTP listener stopped');
    });
  }
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

try {
  start();
} catch (error) {
  const message = error instanceof Error && /^Invalid (acquisition )?configuration:/.test(error.message)
    ? error.message : 'Startup failed';
  console.error(JSON.stringify({ timestamp: new Date().toISOString(), level: 'ERROR', event: 'service.error', message }));
  process.exitCode = 1;
}
