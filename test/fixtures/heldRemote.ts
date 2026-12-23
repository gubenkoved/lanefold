import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, dirname } from 'node:path';

/** A response this big is a pack (the others list refs). */
const PACK_BYTES = 100_000;

export interface HeldRemote {
  readonly url: string;
  /** Sends what is left of the pack that is held (and does not hold the next ones). */
  release(): void;
  /** Breaks the connection of what is held: the fetch fails half-way. */
  drop(): void;
  close(): void;
}

/**
 * Serves a repository over HTTP (`git http-backend`) and stops half-way through the first pack it
 * sends: a fetch from it is as slow as a test needs it to be. The pack must be over 100 KB, and
 * have over 100 objects for git to say that it is receiving them (it unpacks fewer right away).
 */
export async function heldRemote(repo: string): Promise<HeldRemote> {
  let open = false;
  const waiting = new Set<{ go: () => void; response: ServerResponse }>();

  const answer = (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const header = (name: string) => String(request.headers[name] ?? '');
    const backend = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: dirname(repo),
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: decodeURIComponent(url.pathname),
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method ?? 'GET',
        CONTENT_TYPE: header('content-type'),
        HTTP_CONTENT_ENCODING: header('content-encoding'),
        HTTP_GIT_PROTOCOL: header('git-protocol'),
        REMOTE_ADDR: '127.0.0.1',
      },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    request.pipe(backend.stdin);
    const chunks: Buffer[] = [];
    backend.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    backend.on('close', () => {
      // A CGI answer: headers, an empty line, the body.
      const output = Buffer.concat(chunks);
      const end = output.indexOf('\r\n\r\n');
      for (const line of output.subarray(0, end).toString().split('\r\n')) {
        const [name = '', value = ''] = line.split(/: (.*)/s);
        if (name === 'Status') response.statusCode = Number.parseInt(value, 10);
        else response.setHeader(name, value);
      }
      const body = output.subarray(end + 4);
      if (open || body.length < PACK_BYTES) {
        response.end(body);
        return;
      }
      const half = Math.floor(body.length / 2);
      response.write(body.subarray(0, half));
      waiting.add({ go: () => response.end(body.subarray(half)), response });
    });
  };

  const server = createServer(answer);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const settle = (how: (held: { go: () => void; response: ServerResponse }) => void) => {
    open = true;
    for (const held of waiting) how(held);
    waiting.clear();
  };
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${basename(repo)}`,
    release: () => settle((held) => held.go()),
    drop: () => settle((held) => held.response.destroy()),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
