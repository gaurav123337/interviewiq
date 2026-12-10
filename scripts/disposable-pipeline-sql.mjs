/* Shared by the SQL replay and real-worker fixtures. Never inherit a production
 * connection string, service name or credential from the caller's environment. */
import { isAbsolute } from 'node:path';

export function disposableSqlTarget() {
  const container = process.env.APPLY_PIPELINE_SQL_CONTAINER, psql = process.env.APPLY_PIPELINE_SQL_PSQL, port = process.env.APPLY_PIPELINE_SQL_PORT;
  if (container ? psql || port || !/^[A-Za-z0-9][A-Za-z0-9_.-]+$/.test(container)
    : !psql || !isAbsolute(psql) || !/^\d{5}$/.test(port ?? '') || Number(port) < 49152 || Number(port) > 65535) {
    throw new Error('Name a task-owned disposable PostgreSQL container with APPLY_PIPELINE_SQL_CONTAINER, or set APPLY_PIPELINE_SQL_PSQL (absolute executable) and APPLY_PIPELINE_SQL_PORT (49152–65535, loopback only)');
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG|^DOCKER_(HOST|CONTEXT)$/i.test(key)));
  const localDocker = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
  env.PGPASSFILE = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const command = db => {
    const args = ['-X', '-w', '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1'];
    return container ? ['docker', ['--host', localDocker, 'exec', '-i', container, 'psql', ...args]] : [psql, ['-h', '127.0.0.1', '-p', port, ...args]];
  };
  return { env, command };
}
