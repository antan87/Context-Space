/**
 * @module core/dashboard/request
 * One request to a vendor. The address is checked again at the moment of connecting, so a name that starts to point at the
 * person's own network does not get through. Redirects are not followed: the key would go along.
 */
import * as dns from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

export const MAX_ANSWER = 2 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

const own = new BlockList();
/** Never allowed, not even when the person allows their own network: cloud computers hand out keys here. */
const never = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15]] as const) own.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 127], ['fc00::', 7]] as const) own.addSubnet(net, bits, 'ipv6');
for (const [net, bits] of [['169.254.0.0', 16], ['224.0.0.0', 3]] as const) never.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2002::', 16], ['fd00:ec2::254', 128]] as const) never.addSubnet(net, bits, 'ipv6');

export class AddressBlockedError extends Error {}

/** Throws when an IP address may not be used. `plain`: without encryption, which is only for the person's own computer and network. */
export function assertAddress(address: string, allowPrivate: boolean, plain = false): void {
  const bare = address.replace(/^\[|\]$/g, '').split('%')[0]!;
  // ::ffff:127.0.0.1, which URL writes as ::ffff:7f00:1, is the IPv4 address in it.
  const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/i.exec(bare);
  const pair = mapped?.[2] ? [parseInt(mapped[2], 16), parseInt(mapped[3]!, 16)] : null;
  const ip = pair ? [pair[0]! >> 8, pair[0]! & 255, pair[1]! >> 8, pair[1]! & 255].join('.') : mapped?.[1] ?? bare;
  const family = isIP(ip) === 6 ? 'ipv6' : 'ipv4';
  if (never.check(ip, family)) throw new AddressBlockedError('This address is never used, because it can give out keys of the computer itself.');
  const isOwn = own.check(ip, family);
  if (plain && !isOwn) throw new AddressBlockedError('Use an address that starts with https://. Without it, anyone on the way could read the key.');
  if (!allowPrivate && isOwn) throw new AddressBlockedError('This address is on your own computer or network. Allow that in the connection if you meant it.');
}

export interface VendorRequest {
  origin: string;
  path: string;
  body?: string;
  headers: Record<string, string>;
  allowPrivate: boolean;
}
export interface VendorAnswer { status: number; headers: http.IncomingHttpHeaders; text: string }
export type SendRequest = (request: VendorRequest) => Promise<VendorAnswer>;

export const sendRequest: SendRequest = async ({ origin, path, body, headers, allowPrivate }) => {
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new AddressBlockedError('The query leads to another address than the connection.');
  const plain = url.protocol !== 'https:';
  if (plain && !allowPrivate) throw new AddressBlockedError('Use an address that starts with https://.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) assertAddress(host, allowPrivate, plain);
  const lookup: LookupFunction = (name, options, done) => {
    dns.lookup(name, { ...options, all: true }, (error, found) => {
      try {
        if (error) throw error;
        for (const { address } of found) assertAddress(address, allowPrivate, plain);
      } catch (problem) { done(problem as NodeJS.ErrnoException, '', 0); return; }
      if (options.all) done(null, found);
      else done(null, found[0]!.address, found[0]!.family);
    });
  };
  return new Promise<VendorAnswer>((resolve, reject) => {
    const send = plain ? http.request : https.request;
    const request = send(url, {
      method: body === undefined ? 'GET' : 'POST', lookup, agent: false, signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        accept: 'application/json', 'user-agent': 'ContextSpace', ...headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }),
      },
    }, (response) => {
      const parts: Buffer[] = [];
      let size = 0;
      response.on('data', (part: Buffer) => {
        size += part.length;
        if (size > MAX_ANSWER) request.destroy(new Error('The answer is larger than 2 MB. Ask for less.'));
        else parts.push(part);
      });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, text: Buffer.concat(parts).toString('utf8') }));
      response.on('error', reject);
    });
    request.on('error', (error) => reject(error.name === 'AbortError' || error.name === 'TimeoutError' ? new Error('No answer within 20 seconds.') : error));
    request.end(body);
  });
};
