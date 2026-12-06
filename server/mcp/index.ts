import { readFileSync } from 'node:fs'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { parse } from 'dotenv'
import { createQwbClient } from './client.ts'
import { createQwbMcpServer } from './server.ts'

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
	const client = createQwbClient({ baseUrl, bearerToken: settings.QWB_MCP_BEARER_TOKEN?.trim() })
	await createQwbMcpServer(client).connect(new StdioServerTransport())
}

main().catch((error: unknown) => {
	process.stderr.write(`QWB MCP: ${error instanceof Error ? error.message : 'Server startup failed.'}\n`)
	process.exitCode = 1
})
