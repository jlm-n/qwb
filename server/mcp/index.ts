import { readFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, CallToolResultSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { parse } from 'dotenv'
import packageInfo from '../../package.json' with { type: 'json' }
import { parseQwbBaseUrl } from './client.ts'

function readLocalConfiguration() {
	try {
		return parse(readFileSync(new URL('../../tools/.env', import.meta.url), 'utf8'))
	} catch (error) {
		if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
			return {}
		}
		throw error
	}
}

async function main() {
	const settings = { ...readLocalConfiguration(), ...process.env }
	const baseUrl = settings.QWB_MCP_URL?.trim() || `http://127.0.0.1:${settings.QWB_PORT ?? '5173'}`
	const token = settings.QWB_MCP_BEARER_TOKEN?.trim() || settings.QWB_MCP_HTTP_TOKEN?.trim()
	if (!token) {
		throw new Error('Set QWB_MCP_BEARER_TOKEN to the QWB server’s MCP token.')
	}
	const remote = new Client({ name: 'qwb-stdio', version: packageInfo.version })
	const endpoint = new URL('mcp', parseQwbBaseUrl(baseUrl))
	await remote.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
	const server = new Server(remote.getServerVersion() ?? { name: 'qwb', version: packageInfo.version }, {
		capabilities: { tools: {} },
		instructions: remote.getInstructions(),
	})
	server.setRequestHandler(ListToolsRequestSchema, ({ params }, { signal }) => remote.listTools(params, { signal }))
	server.setRequestHandler(CallToolRequestSchema, ({ params }, { signal }) => remote.callTool(params, CallToolResultSchema, { signal }))
	server.onclose = () => {
		remote.close().catch(() => process.stderr.write('QWB MCP: Could not close the HTTP connection.\n'))
	}
	await server.connect(new StdioServerTransport())
}

main().catch((error: unknown) => {
	process.stderr.write(`QWB MCP: ${error instanceof Error ? error.message : 'Server startup failed.'}\n`)
	process.exitCode = 1
})
