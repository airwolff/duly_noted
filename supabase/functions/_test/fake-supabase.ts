// Test double for the supabase-js client used by the Edge Function handlers.
// Every query chain is recorded (table plus each builder call and its
// arguments) so a test can assert the exact filters a write carried, and a
// `respond` callback decides what each awaited chain resolves to. Only the
// surface the handlers use is modelled. The leading underscore keeps this
// directory out of the deploy-coverage check: it is not a function.

import type { SupabaseClient } from '@supabase/supabase-js';

export interface QueryCall {
  table: string;
  ops: Array<{ op: string; args: unknown[] }>;
}

export interface FakeResult {
  data: unknown;
  error: { message: string } | null;
}

export interface FakeHandlers {
  query?: (call: QueryCall) => FakeResult;
  rpc?: (name: string, args: unknown) => FakeResult;
  upload?: (bucket: string, path: string) => FakeResult;
  getUser?: () => { data: { user: { id: string } | null }; error: null };
  inviteUserByEmail?: (email: string) => FakeResult;
  deleteUser?: (id: string) => FakeResult;
}

export interface FakeSupabase {
  client: SupabaseClient;
  queries: QueryCall[];
  rpcs: Array<{ name: string; args: unknown }>;
  uploads: Array<{ bucket: string; path: string }>;
  invites: string[];
  deletedUsers: string[];
}

const OK: FakeResult = { data: null, error: null };

/** Whether the call's chain includes `op(...args)`. */
export function hasOp(call: QueryCall, op: string, ...args: unknown[]): boolean {
  return call.ops.some(
    (o) => o.op === op && JSON.stringify(o.args.slice(0, args.length)) === JSON.stringify(args),
  );
}

export function fakeSupabase(handlers: FakeHandlers = {}): FakeSupabase {
  const queries: QueryCall[] = [];
  const rpcs: FakeSupabase['rpcs'] = [];
  const uploads: FakeSupabase['uploads'] = [];
  const invites: string[] = [];
  const deletedUsers: string[] = [];

  function chain(call: QueryCall): unknown {
    const proxy: unknown = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'then') {
            const result = handlers.query?.(call) ?? OK;
            return (resolve: (value: FakeResult) => unknown) => resolve(result);
          }
          return (...args: unknown[]) => {
            call.ops.push({ op: String(prop), args });
            return proxy;
          };
        },
      },
    );
    return proxy;
  }

  const client = {
    from(table: string) {
      const call: QueryCall = { table, ops: [] };
      queries.push(call);
      return chain(call);
    },
    rpc(name: string, args: unknown) {
      rpcs.push({ name, args });
      return Promise.resolve(handlers.rpc?.(name, args) ?? OK);
    },
    storage: {
      from(bucket: string) {
        return {
          upload(path: string) {
            uploads.push({ bucket, path });
            return Promise.resolve(handlers.upload?.(bucket, path) ?? OK);
          },
        };
      },
    },
    auth: {
      getUser() {
        return Promise.resolve(handlers.getUser?.() ?? { data: { user: null }, error: null });
      },
      admin: {
        inviteUserByEmail(email: string) {
          invites.push(email);
          return Promise.resolve(handlers.inviteUserByEmail?.(email) ?? OK);
        },
        deleteUser(id: string) {
          deletedUsers.push(id);
          return Promise.resolve(handlers.deleteUser?.(id) ?? OK);
        },
      },
    },
  };

  return {
    client: client as unknown as SupabaseClient,
    queries,
    rpcs,
    uploads,
    invites,
    deletedUsers,
  };
}

/** A fetch stand-in that records requests and answers from `respond`. */
export function fakeFetch(respond: (url: string) => Response): {
  fetch: typeof fetch;
  urls: string[];
} {
  const urls: string[] = [];
  const fn = (input: string | URL | Request): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    urls.push(url);
    return Promise.resolve(respond(url));
  };
  return { fetch: fn as typeof fetch, urls };
}

export function jsonRequest(
  body: unknown,
  headers: Record<string, string> = {},
  method = 'POST',
): Request {
  return new Request('http://localhost/fn', {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(body),
  });
}
