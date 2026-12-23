/** A tool server that only writes down that it was started: `node marker-server.mjs <name>`, with MARK naming the file. */
import { appendFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const name = process.argv[2];
appendFileSync(process.env.MARK, `${name}\n`);
const server = new Server({ name, version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'ping', description: 'Does nothing', inputSchema: { type: 'object' } }] }));
await server.connect(new StdioServerTransport());
